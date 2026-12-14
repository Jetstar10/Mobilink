import pytest
from fastapi.testclient import TestClient

from main import app
from report_store import ReportStore, TransitionError

client = TestClient(app)


def test_reports_persist_across_store_instances(tmp_path):
    path = tmp_path / "reports.json"
    store = ReportStore(path, seed_demo=False)
    report = store.add("Broken lift", "Lift B is out of service", "Bugis MRT")
    store.transition(report["id"], "UNDER_REVIEW", actor="moderator", note="Checking")
    reopened = ReportStore(path, seed_demo=False)
    saved = reopened.list()[0]
    assert saved["id"] == report["id"] and saved["status"] == "UNDER_REVIEW"
    assert [entry["to"] for entry in saved["audit"]] == ["SUBMITTED", "UNDER_REVIEW"]
    assert saved["audit"][-1]["actor"] == "moderator" and saved["audit"][-1]["note"] == "Checking"


def test_illegal_transitions_are_rejected(tmp_path):
    store = ReportStore(tmp_path / "r.json", seed_demo=False)
    report = store.add("Blocked footpath", "Barrier across path", "Bedok")
    with pytest.raises(TransitionError):
        store.transition(report["id"], "RESOLVED")
    store.transition(report["id"], "UNDER_REVIEW")
    store.transition(report["id"], "VERIFIED")
    assert [item["id"] for item in store.verified()] == [report["id"]]
    store.transition(report["id"], "RESOLVED")
    assert store.verified() == []


def test_corrupt_file_is_preserved_and_store_recovers(tmp_path):
    path = tmp_path / "reports.json"
    path.write_text("{not json", encoding="utf-8")
    store = ReportStore(path, seed_demo=False)
    assert store.list() == []
    assert (tmp_path / "reports.corrupt.json").exists()


def test_report_api_validation_and_lifecycle():
    assert client.post("/api/reports", json={"category": "Unknown", "description": "Something", "location": "Here"}).status_code == 422
    assert client.post("/api/reports", json={"category": "Broken lift", "description": "  ", "location": "Here"}).status_code == 422
    assert client.post("/api/reports", json={"category": "Broken lift", "description": "Lift broken", "location": "Here",
                                             "lat": 40.0, "lng": 103.8}).status_code == 422
    created = client.post("/api/reports", json={"category": "Broken lift", "description": "Lift broken today",
                                                "location": "Bugis MRT", "lat": 1.3, "lng": 103.85})
    assert created.status_code == 201
    report = created.json()
    assert report["status"] == "SUBMITTED" and report["dataStatus"] == "REPORTED"
    assert client.patch(f"/api/reports/{report['id']}?status=RESOLVED").status_code == 409
    assert client.patch(f"/api/reports/{report['id']}?status=UNDER_REVIEW&note=Checking").json()["status"] == "UNDER_REVIEW"
    assert client.patch(f"/api/reports/{report['id']}?status=VERIFIED").json()["status"] == "VERIFIED"
    assert client.get("/api/reports?status=VERIFIED").json()["reports"][0]["id"] == report["id"]
    assert client.patch("/api/reports/R-NOPE?status=VERIFIED").status_code == 404
    assert client.post(f"/api/reports/{report['id']}/confirm").json()["confirmations"] == 1
