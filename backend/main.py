import os
import secrets
from typing import Literal, Optional

from fastapi import Depends, FastAPI, Header, HTTPException, Query, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field, field_validator

from config import SIMULATED, UNAVAILABLE, environment, iso_now, is_production, simulation_enabled
from engine import simulation
from providers import ProviderError, ProviderNotConfigured
from providers.lta import LTADataMallClient
from report_store import CATEGORIES, ReportNotFound, TransitionError
from routing import WalkingRouteError

app = FastAPI(title="MOBILINK API", version="2.0.0")
allowed_origins = [origin.strip() for origin in os.getenv("CORS_ALLOW_ORIGINS", "*").split(",") if origin.strip()]
app.add_middleware(
    CORSMiddleware,
    allow_origins=allowed_origins,
    allow_credentials=allowed_origins != ["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)
lta_client = LTADataMallClient()


# --------------------------------------------------------------------- models
class Profile(BaseModel):
    walkingDistance: int = Field(500, ge=50, le=5000)
    maxContinuousWalk: Optional[int] = Field(None, ge=50, le=5000)
    maxTotalWalk: Optional[int] = Field(None, ge=50, le=10000)
    walkingEndurance: int = 15
    standingTolerance: int = 10
    wheelchair: bool = False
    stepFree: bool = False
    walkingAid: bool = False
    balanceSensitive: bool = False
    preferLift: bool = True
    transferTolerance: int = Field(2, ge=0, le=5)
    fewerTransfers: bool = True
    restOpportunities: bool = False
    maxCost: Optional[float] = Field(None, ge=0, le=50)


class JourneyRequest(BaseModel):
    origin: str = Field(min_length=1, max_length=200)
    destination: str = Field(min_length=1, max_length=200)
    departureTime: str = "Now"
    profile: Profile = Field(default_factory=Profile)


class ReportRequest(BaseModel):
    category: str
    description: str = Field(min_length=5, max_length=500)
    location: str = Field(min_length=3, max_length=120)
    lat: Optional[float] = None
    lng: Optional[float] = None
    photoName: Optional[str] = Field(None, max_length=120)

    @field_validator("category")
    @classmethod
    def known_category(cls, value):
        if value not in CATEGORIES:
            raise ValueError(f"category must be one of: {', '.join(CATEGORIES)}")
        return value

    @field_validator("description", "location")
    @classmethod
    def not_blank(cls, value):
        if not value.strip():
            raise ValueError("must not be blank")
        return value

    @field_validator("lat")
    @classmethod
    def singapore_lat(cls, value):
        if value is not None and not 1.15 <= value <= 1.48:
            raise ValueError("latitude must be inside Singapore")
        return value

    @field_validator("lng")
    @classmethod
    def singapore_lng(cls, value):
        if value is not None and not 103.6 <= value <= 104.1:
            raise ValueError("longitude must be inside Singapore")
        return value


class ScenarioRequest(BaseModel):
    type: Literal[
        "BUS_CROWDED", "SEATS_OCCUPIED", "SEATS_AVAILABLE", "BAY_OCCUPIED", "BAY_AVAILABLE", "RAMP_FAULT", "CLEAR_BUS",
        "LIFT_BREAKDOWN", "TRAIN_DISRUPTION", "PEDESTRIAN_OBSTRUCTION", "DEMAND_INCREASE", "RESET",
    ]
    busId: Optional[str] = None


# --------------------------------------------------------------- dependencies
def require_admin(authorization: Optional[str] = Header(None)):
    token = os.getenv("ADMIN_API_TOKEN")
    if token:
        supplied = (authorization or "").removeprefix("Bearer ").strip()
        if not supplied or not secrets.compare_digest(supplied, token):
            raise HTTPException(status_code=401, detail="Administrator sign-in required.")
        return "admin"
    if is_production():
        raise HTTPException(status_code=503, detail="Admin actions are disabled: ADMIN_API_TOKEN is not configured.")
    return "local-demo-admin"


def require_simulation():
    if not simulation_enabled():
        raise HTTPException(status_code=503, detail={
            "dataStatus": UNAVAILABLE,
            "message": "Simulated transport data is disabled in production. Live bus data requires LTA_ACCOUNT_KEY.",
        })


clients: set[WebSocket] = set()


async def broadcast(event: dict):
    for client in list(clients):
        try:
            await client.send_json(event)
        except Exception:
            clients.discard(client)


# ------------------------------------------------------------------ endpoints
@app.get("/api/health")
def health():
    return {
        "status": "ok",
        "mode": "SIMULATION" if simulation_enabled() else "PRODUCTION",
        "environment": environment(),
        "time": iso_now(),
        "providers": {
            "transitRouting": simulation.transit_provider_name if simulation.transit_provider_name != "onemap" or (
                simulation.transit_provider and simulation.transit_provider.configured) else "onemap (not configured)",
            "walkingRouting": "OSM foot router",
            "busArrivals": "LTA DataMall" if lta_client.configured else "unavailable (LTA_ACCOUNT_KEY not set)",
            "adminAuth": "token" if os.getenv("ADMIN_API_TOKEN") else ("disabled" if is_production() else "open (local demo)"),
        },
    }


@app.get("/api/simulation/status")
def simulation_status():
    return simulation.status()


@app.post("/api/simulation/control", dependencies=[Depends(require_simulation)])
async def simulation_control(action: str, actor: str = Depends(require_admin)):
    result = simulation.control(action)
    await broadcast({"type": "simulation-updated", "action": action, "at": iso_now()})
    return result


@app.post("/api/simulation/scenario", dependencies=[Depends(require_simulation)])
async def trigger_scenario(request: ScenarioRequest, actor: str = Depends(require_admin)):
    result = simulation.trigger(request.type, request.busId, actor=actor)
    if not result["ok"]:
        raise HTTPException(status_code=404 if "not found" in result["message"] else 400, detail=result["message"])
    await broadcast({"type": "simulation-updated", "scenario": request.type, "busId": result.get("busId"), "at": iso_now()})
    return result


@app.get("/api/transport/stops", dependencies=[Depends(require_simulation)])
def transport_stops():
    return {"stops": simulation.stops(), "source": "SIMULATED", "dataStatus": SIMULATED}


@app.get("/api/transport/buses", dependencies=[Depends(require_simulation)])
def buses():
    return {"buses": simulation.buses(), "routes": simulation.bus_routes(), "source": "SIMULATED", "dataStatus": SIMULATED,
            "disclaimer": "Demonstration services D1–D3 are simulated. Positions, arrivals and seat states are not live."}


@app.get("/api/transport/bus-arrivals/{stop_code}")
def bus_arrivals(stop_code: str, serviceNo: Optional[str] = None):
    try:
        return lta_client.bus_arrivals(stop_code, serviceNo)
    except ValueError as error:
        raise HTTPException(status_code=422, detail=str(error)) from error
    except ProviderNotConfigured as error:
        raise HTTPException(status_code=503, detail={"dataStatus": UNAVAILABLE, "message": str(error)}) from error
    except ProviderError as error:
        raise HTTPException(status_code=502, detail={"dataStatus": UNAVAILABLE, "message": str(error)}) from error


@app.get("/api/transport/mrt", dependencies=[Depends(require_simulation)])
def mrt():
    return {"lines": simulation.mrt(), "source": "SIMULATED", "dataStatus": SIMULATED}


@app.get("/api/transport/mrt-network")
def mrt_network():
    return simulation.mrt_lines()


@app.get("/api/map")
def accessibility_map():
    return {
        "locations": simulation.map_locations() if simulation_enabled() else [],
        "stations": simulation.map_stations(),
        "source": "SIMULATED",
        "sources": {"locations": "SIMULATED", "stations": "OPENSTREETMAP"},
    }


@app.post("/api/journey/plan")
def plan_journey(request: JourneyRequest):
    try:
        return simulation.plan(request.model_dump())
    except WalkingRouteError as error:
        raise HTTPException(status_code=502, detail=str(error)) from error
    except ProviderNotConfigured as error:
        raise HTTPException(status_code=503, detail=str(error)) from error
    except ProviderError as error:
        raise HTTPException(status_code=502, detail=str(error)) from error


@app.get("/api/seat-status", dependencies=[Depends(require_simulation)])
def seat_status():
    return simulation.seat_status()


@app.get("/api/predictions/{bus_id}", dependencies=[Depends(require_simulation)])
def seat_prediction(bus_id: str):
    return simulation.predict(bus_id)


@app.get("/api/reports")
def reports(status: Optional[Literal["SUBMITTED", "UNDER_REVIEW", "VERIFIED", "REJECTED", "RESOLVED"]] = None):
    return {"reports": simulation.reports(status), "categories": list(CATEGORIES), "asOf": iso_now()}


@app.post("/api/reports", status_code=201)
async def submit_report(request: ReportRequest):
    report = simulation.add_report(request.model_dump())
    await broadcast({"type": "reports-updated", "at": iso_now()})
    return report


@app.patch("/api/reports/{report_id}")
async def update_report(report_id: str, status: Literal["UNDER_REVIEW", "VERIFIED", "REJECTED", "RESOLVED"],
                        note: str = Query("", max_length=300), actor: str = Depends(require_admin)):
    try:
        report = simulation.update_report(report_id, status, actor=actor, note=note)
    except ReportNotFound as error:
        raise HTTPException(status_code=404, detail="Report not found") from error
    except TransitionError as error:
        raise HTTPException(status_code=409, detail=str(error)) from error
    await broadcast({"type": "reports-updated", "at": iso_now()})
    return report


@app.post("/api/reports/{report_id}/confirm")
def confirm_report(report_id: str):
    try:
        return simulation.confirm_report(report_id)
    except ReportNotFound as error:
        raise HTTPException(status_code=404, detail="Report not found") from error


@app.get("/api/dashboard/analytics", dependencies=[Depends(require_simulation)])
def analytics():
    return simulation.analytics()


@app.websocket("/ws")
async def websocket_endpoint(websocket: WebSocket):
    await websocket.accept()
    clients.add(websocket)
    try:
        while True:
            await websocket.receive_text()
    except WebSocketDisconnect:
        clients.discard(websocket)
