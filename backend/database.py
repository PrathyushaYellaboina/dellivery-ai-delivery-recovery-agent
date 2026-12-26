import json
import os
import sqlite3
import uuid
from datetime import datetime, timezone
from typing import Any, Optional


def utc_now() -> str:
    return datetime.now(timezone.utc).isoformat()


class Database:
    def __init__(self, path: Optional[str] = None) -> None:
        self.path = path or os.getenv("DATABASE_PATH", "./dellivery.db")
        self.conn = sqlite3.connect(self.path, check_same_thread=False)
        self.conn.row_factory = sqlite3.Row
        self.conn.execute("PRAGMA journal_mode = WAL;")
        self.conn.execute("PRAGMA foreign_keys = ON;")
        self._init_schema()
        self._session_keys: dict[str, str] = {}

    def _init_schema(self) -> None:
        self.conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS Shipments (
                awb TEXT PRIMARY KEY,
                ndr_id TEXT,
                brand TEXT NOT NULL,
                reason_code TEXT NOT NULL,
                courier_remark TEXT,
                attempt_no INTEGER DEFAULT 1,
                attempted_at TEXT,
                payment_mode TEXT DEFAULT 'COD',
                payment_link TEXT,
                cod_amount REAL DEFAULT 0,
                customer_name TEXT NOT NULL,
                customer_phone_masked TEXT,
                preferred_language TEXT,
                address_line1 TEXT NOT NULL,
                address_landmark TEXT,
                address_city TEXT NOT NULL,
                address_pincode TEXT NOT NULL,
                items_json TEXT DEFAULT '[]',
                tms_status TEXT DEFAULT 'NDR',
                internal_status TEXT DEFAULT 'OPEN',
                outcome TEXT,
                next_attempt_date TEXT,
                next_attempt_slot TEXT,
                opted_out INTEGER DEFAULT 0,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL,
                resolved_at TEXT
            );

            CREATE TABLE IF NOT EXISTS Conversations (
                id TEXT PRIMARY KEY,
                awb TEXT NOT NULL,
                language TEXT DEFAULT 'en',
                status TEXT DEFAULT 'OPEN',
                owner TEXT DEFAULT 'AI',
                is_eval INTEGER DEFAULT 0,
                last_outcome TEXT,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL,
                closed_at TEXT,
                FOREIGN KEY (awb) REFERENCES Shipments(awb)
            );

            CREATE TABLE IF NOT EXISTS Messages (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                conversation_id TEXT NOT NULL,
                role TEXT NOT NULL,
                text TEXT NOT NULL,
                masked_text TEXT NOT NULL,
                language TEXT,
                intent TEXT,
                tms_action TEXT,
                tms_verified INTEGER DEFAULT 0,
                created_at TEXT NOT NULL,
                FOREIGN KEY (conversation_id) REFERENCES Conversations(id)
            );

            CREATE TABLE IF NOT EXISTS ShipmentEvents (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                awb TEXT NOT NULL,
                source TEXT NOT NULL,
                event_type TEXT NOT NULL,
                detail TEXT NOT NULL,
                metadata_json TEXT,
                created_at TEXT NOT NULL,
                FOREIGN KEY (awb) REFERENCES Shipments(awb)
            );

            CREATE TABLE IF NOT EXISTS Outcomes (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                awb TEXT NOT NULL,
                conversation_id TEXT NOT NULL,
                outcome_type TEXT NOT NULL,
                details_json TEXT NOT NULL,
                tms_write_status TEXT NOT NULL,
                tms_response_json TEXT,
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS IdempotencyRecords (
                idempotency_key TEXT PRIMARY KEY,
                awb TEXT NOT NULL,
                operation TEXT NOT NULL,
                request_hash TEXT NOT NULL,
                status TEXT NOT NULL,
                response_json TEXT,
                attempts INTEGER DEFAULT 0,
                last_error TEXT,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS CustomerOptOuts (
                awb TEXT PRIMARY KEY,
                conversation_id TEXT,
                reason TEXT NOT NULL,
                tms_synced INTEGER DEFAULT 0,
                created_at TEXT NOT NULL
            );
            """
        )
        self.conn.commit()

    def register_key(self, conversation_id: str, api_key: str) -> None:
        self._session_keys[conversation_id] = api_key

    def resolve_key(self, conversation_id: str) -> Optional[str]:
        return self._session_keys.get(conversation_id) or os.getenv("TMS_API_KEY")

    def upsert_shipment(self, ndr: dict[str, Any], detail: Optional[dict[str, Any]] = None) -> dict[str, Any]:
        now = utc_now()
        existing = self.get_shipment(ndr["awb"])
        addr = (detail or {}).get("address") or ndr.get("address") or {}
        phone = (ndr.get("customer") or {}).get("phone") or ""
        masked_phone = f"{phone[:2]}****{phone[-2:]}" if len(phone) >= 4 else None
        opted = 1 if (detail or {}).get("opted_out") or (existing and existing["opted_out"]) else 0
        self.conn.execute(
            """
            INSERT INTO Shipments (
                awb, ndr_id, brand, reason_code, courier_remark, attempt_no, attempted_at,
                payment_mode, payment_link, cod_amount, customer_name, customer_phone_masked,
                preferred_language, address_line1, address_landmark, address_city, address_pincode,
                items_json, tms_status, internal_status, opted_out, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(awb) DO UPDATE SET
                tms_status = excluded.tms_status,
                payment_mode = excluded.payment_mode,
                address_line1 = excluded.address_line1,
                address_landmark = COALESCE(excluded.address_landmark, Shipments.address_landmark),
                address_city = excluded.address_city,
                address_pincode = excluded.address_pincode,
                opted_out = MAX(Shipments.opted_out, excluded.opted_out),
                updated_at = excluded.updated_at
            """,
            (
                ndr["awb"],
                ndr.get("ndr_id"),
                ndr.get("brand", "Unknown"),
                ndr.get("reason_code", "UNKNOWN"),
                ndr.get("courier_remark"),
                ndr.get("attempt_no", 1),
                ndr.get("attempted_at", now),
                (detail or {}).get("payment_mode", ndr.get("payment_mode", "COD")),
                (detail or {}).get("payment_link"),
                ndr.get("cod_amount", 0),
                (ndr.get("customer") or {}).get("name", "Customer"),
                masked_phone,
                (ndr.get("customer") or {}).get("preferred_language"),
                addr.get("line1", ""),
                addr.get("landmark"),
                addr.get("city", ""),
                addr.get("pincode", ""),
                json.dumps(ndr.get("items", [])),
                (detail or {}).get("status", "NDR"),
                existing["internal_status"] if existing else ("OPTED_OUT" if opted else "OPEN"),
                opted,
                existing["created_at"] if existing else now,
                now,
            ),
        )
        self.conn.commit()
        return self.get_shipment(ndr["awb"])  # type: ignore[return-value]

    def get_shipment(self, awb: str) -> Optional[dict[str, Any]]:
        row = self.conn.execute("SELECT * FROM Shipments WHERE awb = ?", (awb,)).fetchone()
        return dict(row) if row else None

    def list_shipments(self, status: Optional[str] = None, reason: Optional[str] = None) -> list[dict[str, Any]]:
        clauses: list[str] = []
        params: list[Any] = []
        if status and status != "ALL":
            clauses.append("internal_status = ?")
            params.append(status)
        if reason and reason != "ALL":
            clauses.append("reason_code = ?")
            params.append(reason)
        where = f"WHERE {' AND '.join(clauses)}" if clauses else ""
        rows = self.conn.execute(
            f"SELECT * FROM Shipments {where} ORDER BY updated_at DESC LIMIT 100", params
        ).fetchall()
        return [dict(r) for r in rows]

    def create_conversation(self, awb: str, language: str, is_eval: bool = False) -> dict[str, Any]:
        cid = f"conv_{uuid.uuid4().hex[:12]}"
        now = utc_now()
        self.conn.execute(
            """
            INSERT INTO Conversations (id, awb, language, status, owner, is_eval, created_at, updated_at)
            VALUES (?, ?, ?, 'OPEN', 'AI', ?, ?, ?)
            """,
            (cid, awb, language, 1 if is_eval else 0, now, now),
        )
        self.conn.execute(
            "UPDATE Shipments SET internal_status = CASE WHEN internal_status='OPEN' THEN 'CONTACTED' ELSE internal_status END, updated_at=? WHERE awb=?",
            (now, awb),
        )
        self.conn.commit()
        return self.get_conversation(cid)  # type: ignore[return-value]

    def get_conversation(self, cid: str) -> Optional[dict[str, Any]]:
        row = self.conn.execute("SELECT * FROM Conversations WHERE id = ?", (cid,)).fetchone()
        return dict(row) if row else None

    def add_message(
        self,
        conversation_id: str,
        role: str,
        text: str,
        masked_text: str,
        language: Optional[str] = None,
        intent: Optional[str] = None,
        tms_action: Optional[str] = None,
        tms_verified: bool = False,
    ) -> None:
        now = utc_now()
        self.conn.execute(
            """
            INSERT INTO Messages (conversation_id, role, text, masked_text, language, intent, tms_action, tms_verified, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (conversation_id, role, text, masked_text, language, intent, tms_action, 1 if tms_verified else 0, now),
        )
        self.conn.execute("UPDATE Conversations SET updated_at=? WHERE id=?", (now, conversation_id))
        self.conn.commit()

    def get_messages(self, conversation_id: str) -> list[dict[str, Any]]:
        rows = self.conn.execute(
            "SELECT * FROM Messages WHERE conversation_id = ? ORDER BY id ASC", (conversation_id,)
        ).fetchall()
        return [dict(r) for r in rows]

    def add_event(self, awb: str, source: str, event_type: str, detail: str, metadata: Optional[dict[str, Any]] = None) -> None:
        self.conn.execute(
            "INSERT INTO ShipmentEvents (awb, source, event_type, detail, metadata_json, created_at) VALUES (?, ?, ?, ?, ?, ?)",
            (awb, source, event_type, detail, json.dumps(metadata) if metadata else None, utc_now()),
        )
        self.conn.commit()

    def get_timeline(self, awb: str) -> list[dict[str, Any]]:
        rows = self.conn.execute(
            "SELECT * FROM ShipmentEvents WHERE awb = ? ORDER BY created_at DESC, id DESC", (awb,)
        ).fetchall()
        return [dict(r) for r in rows]

    def record_idempotency(
        self,
        key: str,
        awb: str,
        operation: str,
        request_hash: str,
        status: str,
        attempts: int,
        response: Optional[dict[str, Any]] = None,
        error: Optional[str] = None,
    ) -> None:
        now = utc_now()
        self.conn.execute(
            """
            INSERT INTO IdempotencyRecords (
                idempotency_key, awb, operation, request_hash, status, response_json, attempts, last_error, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(idempotency_key) DO UPDATE SET
                status = excluded.status,
                response_json = COALESCE(excluded.response_json, IdempotencyRecords.response_json),
                attempts = excluded.attempts,
                last_error = excluded.last_error,
                updated_at = excluded.updated_at
            """,
            (key, awb, operation, request_hash, status, json.dumps(response) if response else None, attempts, error, now, now),
        )
        self.conn.commit()

    def get_idempotency(self, key: str) -> Optional[dict[str, Any]]:
        row = self.conn.execute(
            "SELECT * FROM IdempotencyRecords WHERE idempotency_key = ?", (key,)
        ).fetchone()
        return dict(row) if row else None

    def record_opt_out(self, awb: str, cid: Optional[str], reason: str, tms_synced: bool) -> None:
        now = utc_now()
        self.conn.execute(
            """
            INSERT INTO CustomerOptOuts (awb, conversation_id, reason, tms_synced, created_at)
            VALUES (?, ?, ?, ?, ?)
            ON CONFLICT(awb) DO UPDATE SET tms_synced = MAX(CustomerOptOuts.tms_synced, excluded.tms_synced)
            """,
            (awb, cid, reason, 1 if tms_synced else 0, now),
        )
        self.conn.execute(
            "UPDATE Shipments SET opted_out=1, internal_status='OPTED_OUT', resolved_at=COALESCE(resolved_at, ?), updated_at=? WHERE awb=?",
            (now, now, awb),
        )
        self.conn.commit()

    def is_opted_out(self, awb: str) -> bool:
        row = self.conn.execute("SELECT awb FROM CustomerOptOuts WHERE awb = ?", (awb,)).fetchone()
        return row is not None

    def get_metrics(self) -> dict[str, Any]:
        rows = [dict(r) for r in self.conn.execute("SELECT * FROM Shipments").fetchall()]
        total = len(rows)
        contacted = sum(1 for r in rows if r["internal_status"] != "OPEN")
        resolved = sum(1 for r in rows if r["internal_status"] in ("RESOLVED", "RTO", "OPTED_OUT"))
        rescued = sum(
            1
            for r in rows
            if r["outcome"] in ("REATTEMPT_SCHEDULED", "ADDRESS_UPDATED", "PREPAID_REQUESTED")
        )
        return {
            "total_ndr": total,
            "contacted": contacted,
            "resolved": resolved,
            "rescued": rescued,
            "rescued_percentage": round((rescued / resolved) * 100, 1) if resolved else 0.0,
        }
