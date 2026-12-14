"""Durable accessibility-report store (JSON file, atomic writes).

Lifecycle: SUBMITTED -> UNDER_REVIEW -> VERIFIED | REJECTED; VERIFIED -> RESOLVED;
SUBMITTED may also be REJECTED directly. Every change is appended to `audit`.
Only VERIFIED reports are used by the journey planner.
"""
import json
import os
from pathlib import Path
import tempfile
import threading
import uuid

from config import REPORTED, SIMULATED, iso_now

CATEGORIES = ("Broken lift", "Blocked footpath", "Damaged ramp", "Inaccessible crossing", "Missing kerb ramp",
              "Uneven surface", "No shelter", "Other")
STATUSES = ("SUBMITTED", "UNDER_REVIEW", "VERIFIED", "REJECTED", "RESOLVED")
TRANSITIONS = {
    "SUBMITTED": {"UNDER_REVIEW", "REJECTED"},
    "UNDER_REVIEW": {"VERIFIED", "REJECTED"},
    "VERIFIED": {"RESOLVED"},
    "REJECTED": {"UNDER_REVIEW"},
    "RESOLVED": set(),
}


class TransitionError(ValueError):
    pass


class ReportNotFound(KeyError):
    pass


def _seed_reports():
    now = iso_now()
    return [
        {"id": "R-1001", "category": "Broken lift", "description": "Lift at platform level 2 is out of service.",
         "location": "Jurong East MRT", "lat": None, "lng": None, "status": "VERIFIED", "timestamp": now,
         "confirmations": 4, "dataStatus": SIMULATED, "source": "Demonstration seed data",
         "audit": [{"from": None, "to": "VERIFIED", "actor": "seed", "at": now, "note": "Demonstration seed report"}]},
        {"id": "R-1002", "category": "Blocked footpath", "description": "Temporary construction barriers narrowed the footpath.",
         "location": "Clementi Avenue 3", "lat": 1.3128, "lng": 103.7641, "status": "UNDER_REVIEW", "timestamp": now,
         "confirmations": 2, "dataStatus": SIMULATED, "source": "Demonstration seed data",
         "audit": [{"from": None, "to": "UNDER_REVIEW", "actor": "seed", "at": now, "note": "Demonstration seed report"}]},
    ]


class ReportStore:
    def __init__(self, path: Path | None = None, seed_demo=True):
        self.path = Path(path) if path else None
        self.seed_demo = seed_demo
        self._lock = threading.Lock()
        self._reports = self._load()

    def _load(self):
        if self.path and self.path.exists():
            try:
                with self.path.open(encoding="utf-8") as handle:
                    data = json.load(handle)
                if isinstance(data, list):
                    return data
            except (OSError, ValueError):
                corrupt = self.path.with_suffix(".corrupt.json")
                os.replace(self.path, corrupt)
        reports = _seed_reports() if self.seed_demo else []
        self._reports = reports
        self._save()
        return reports

    def _save(self):
        if not self.path:
            return
        self.path.parent.mkdir(parents=True, exist_ok=True)
        descriptor, temporary = tempfile.mkstemp(dir=self.path.parent, prefix=".reports-", suffix=".json")
        with os.fdopen(descriptor, "w", encoding="utf-8") as handle:
            json.dump(self._reports, handle, indent=1, ensure_ascii=False)
        os.replace(temporary, self.path)

    def reset(self):
        with self._lock:
            self._reports = _seed_reports() if self.seed_demo else []
            self._save()

    def list(self, status=None):
        reports = self._reports
        if status:
            reports = [report for report in reports if report["status"] == status]
        return [dict(report) for report in reports]

    def verified(self):
        return [report for report in self._reports if report["status"] == "VERIFIED"]

    def _find(self, report_id):
        for report in self._reports:
            if report["id"] == report_id:
                return report
        raise ReportNotFound(report_id)

    def add(self, category, description, location, lat=None, lng=None, photo_name=None):
        now = iso_now()
        report = {
            "id": f"R-{uuid.uuid4().hex[:6].upper()}", "category": category, "description": description.strip(),
            "location": location.strip(), "lat": lat, "lng": lng, "photoName": photo_name, "status": "SUBMITTED",
            "timestamp": now, "confirmations": 0, "dataStatus": REPORTED, "source": "Passenger report (unverified until reviewed)",
            "audit": [{"from": None, "to": "SUBMITTED", "actor": "passenger", "at": now, "note": ""}],
        }
        with self._lock:
            self._reports.insert(0, report)
            self._save()
        return dict(report)

    def transition(self, report_id, status, actor="admin", note=""):
        if status not in STATUSES:
            raise TransitionError(f"Unknown status {status}.")
        with self._lock:
            report = self._find(report_id)
            current = report["status"]
            if status not in TRANSITIONS[current]:
                allowed = ", ".join(sorted(TRANSITIONS[current])) or "none"
                raise TransitionError(f"Cannot change a {current} report to {status}. Allowed: {allowed}.")
            report["status"] = status
            report["updatedAt"] = iso_now()
            report["audit"].append({"from": current, "to": status, "actor": actor, "at": report["updatedAt"], "note": note})
            self._save()
            return dict(report)

    def confirm(self, report_id):
        with self._lock:
            report = self._find(report_id)
            report["confirmations"] = report.get("confirmations", 0) + 1
            self._save()
            return dict(report)
