import asyncio
import hashlib
import json
import os
import random
import time
from collections import deque
from datetime import datetime, timedelta, timezone
from typing import Any, Callable, Optional
import httpx
from database import Database

DEFAULT_BASE_URL = "https://d2fx6o52qv8n2b.cloudfront.net"


class TmsError(Exception):
    def __init__(self, message: str, status: int = 500, code: str = "TMS_ERROR") -> None:
        super().__init__(message)
        self.status = status
        self.code = code


def valid_ist_dates() -> list[str]:
    ist = timezone(timedelta(hours=5, minutes=30))
    now = datetime.now(ist)
    out: list[str] = []
    for offset in range(0, 4):
        d = now + timedelta(days=offset)
        if d.weekday() == 6:  # Sunday excluded
            continue
        out.append(d.strftime("%Y-%m-%d"))
    return out


class SlidingWindowLimiter:
    def __init__(self, max_requests: int = 28, window_seconds: float = 60.0) -> None:
        self.max_requests = max_requests
        self.window_seconds = window_seconds
        self._hits: dict[str, deque[float]] = {}

    async def acquire(self, api_key: str) -> None:
        bucket_key = hashlib.sha256(api_key.encode()).hexdigest()[:12]
        q = self._hits.setdefault(bucket_key, deque())
        while True:
            now = time.monotonic()
            while q and now - q[0] >= self.window_seconds:
                q.popleft()
            if len(q) < self.max_requests:
                q.append(now)
                return
            wait = max(0.2, self.window_seconds - (now - q[0]) + 0.05)
            await asyncio.sleep(min(wait, 15.0))


class TmsClient:
    def __init__(
        self,
        db: Database,
        base_url: Optional[str] = None,
        transport: Optional[httpx.AsyncBaseTransport] = None,
        max_retries: int = 4,
    ) -> None:
        self.db = db
        self.base_url = (base_url or os.getenv("TMS_BASE_URL") or DEFAULT_BASE_URL).rstrip("/")
        self.transport = transport
        self.max_retries = max_retries
        self.limiter = SlidingWindowLimiter(max_requests=28, window_seconds=60.0)

    async def create_sandbox_tenant(self, name: str = "dellivery-fastapi") -> dict[str, Any]:
        return await self._request("POST", "/v1/sandbox/tenants", api_key=None, json_body={"name": name})

    async def list_ndr(
        self,
        api_key: str,
        status: str = "open",
        page: int = 1,
        per_page: int = 50,
        awb: Optional[str] = None,
    ) -> dict[str, Any]:
        params: dict[str, Any] = {"awb": awb} if awb else {"status": status, "page": page, "per_page": per_page}
        return await self._request("GET", "/v1/ndr", api_key=api_key, params=params)

    async def get_shipment(self, awb: str, api_key: str) -> dict[str, Any]:
        return await self._request("GET", f"/v1/shipments/{awb}", api_key=api_key)

    async def check_pincode(self, pincode: str, api_key: str) -> dict[str, Any]:
        return await self._request("GET", f"/v1/pincodes/{pincode}", api_key=api_key)

    async def schedule_reattempt(
        self, awb: str, api_key: str, date: str, slot: str, note: str, idempotency_key: Optional[str] = None
    ) -> tuple[dict[str, Any], str, bool]:
        payload = {"date": date, "slot": slot, "note": note}
        return await self._idempotent_write(
            awb,
            "reattempt",
            f"/v1/shipments/{awb}/reattempt",
            payload,
            api_key,
            idempotency_key,
            lambda s: s.get("status") == "REATTEMPT_SCHEDULED"
            and (s.get("next_attempt") or {}).get("date") == date
            and (s.get("next_attempt") or {}).get("slot") == slot,
        )

    async def update_address(
        self, awb: str, api_key: str, line1: str, landmark: str, city: str, pincode: str, idempotency_key: Optional[str] = None
    ) -> tuple[dict[str, Any], str, bool]:
        payload = {"line1": line1, "landmark": landmark, "city": city, "pincode": pincode}
        return await self._idempotent_write(
            awb,
            "address",
            f"/v1/shipments/{awb}/address",
            payload,
            api_key,
            idempotency_key,
            lambda s: (s.get("address") or {}).get("pincode") == pincode,
        )

    async def request_prepaid(self, awb: str, api_key: str, idempotency_key: Optional[str] = None) -> tuple[dict[str, Any], str, bool]:
        return await self._idempotent_write(
            awb,
            "payment_mode",
            f"/v1/shipments/{awb}/payment-mode",
            {"mode": "prepaid"},
            api_key,
            idempotency_key,
            lambda s: s.get("payment_mode") in ("PREPAID_PENDING", "PREPAID"),
        )

    async def confirm_rto(self, awb: str, api_key: str, reason: str, idempotency_key: Optional[str] = None) -> tuple[dict[str, Any], str, bool]:
        return await self._idempotent_write(
            awb,
            "rto",
            f"/v1/shipments/{awb}/rto",
            {"reason": reason},
            api_key,
            idempotency_key,
            lambda s: "RTO" in str(s.get("status", "")).upper(),
        )

    async def opt_out(self, awb: str, api_key: str, idempotency_key: Optional[str] = None) -> tuple[dict[str, Any], str, bool]:
        return await self._idempotent_write(
            awb,
            "opt_out",
            f"/v1/shipments/{awb}/opt-out",
            {},
            api_key,
            idempotency_key,
            lambda s: s.get("opted_out") is True,
        )

    async def _idempotent_write(
        self,
        awb: str,
        operation: str,
        path: str,
        payload: dict[str, Any],
        api_key: str,
        explicit_key: Optional[str],
        reconcile_fn: Callable[[dict[str, Any]], bool],
    ) -> tuple[dict[str, Any], str, bool]:
        req_hash = hashlib.sha256(f"{awb}:{operation}:{json.dumps(payload, sort_keys=True)}".encode()).hexdigest()
        key = explicit_key or f"dlv_{operation}_{awb}_{req_hash[:12]}"
        existing = self.db.get_idempotency(key)
        if existing and existing["status"] in ("SUCCEEDED", "RECONCILED") and existing["response_json"]:
            return json.loads(existing["response_json"]), key, existing["status"] == "RECONCILED"

        attempts = existing["attempts"] if existing else 0
        for attempt in range(1, self.max_retries + 1):
            attempts += 1
            self.db.record_idempotency(key, awb, operation, req_hash, "IN_PROGRESS", attempts)
            try:
                resp = await self._request_once("POST", path, api_key=api_key, json_body=payload, idempotency_key=key)
                self.db.record_idempotency(key, awb, operation, req_hash, "SUCCEEDED", attempts, response=resp)
                return resp, key, False
            except TmsError as exc:
                if exc.status in (429,) or exc.status >= 500 or exc.status == 0:
                    if exc.status != 429:
                        try:
                            state = await self.get_shipment(awb, api_key)
                            if reconcile_fn(state):
                                self.db.record_idempotency(key, awb, operation, req_hash, "RECONCILED", attempts, response=state, error="Recovered lost response")
                                return state, key, True
                        except TmsError:
                            pass
                    if attempt < self.max_retries:
                        await asyncio.sleep(min(0.3 * (2 ** (attempt - 1)) + random.random() * 0.1, 8.0))
                        continue
                self.db.record_idempotency(key, awb, operation, req_hash, "FAILED", attempts, error=str(exc))
                raise
        raise TmsError("Exhausted write retries", 503, "RETRY_EXHAUSTED")

    async def _request(
        self,
        method: str,
        path: str,
        api_key: Optional[str],
        params: Optional[dict[str, Any]] = None,
        json_body: Optional[dict[str, Any]] = None,
    ) -> dict[str, Any]:
        for attempt in range(1, self.max_retries + 1):
            try:
                return await self._request_once(method, path, api_key, params=params, json_body=json_body)
            except TmsError as exc:
                if (exc.status >= 500 or exc.status in (0, 429)) and attempt < self.max_retries:
                    await asyncio.sleep(min(0.3 * (2 ** (attempt - 1)), 6.0))
                    continue
                raise
        raise TmsError("Exhausted retries", 503, "RETRY_EXHAUSTED")

    async def _request_once(
        self,
        method: str,
        path: str,
        api_key: Optional[str],
        params: Optional[dict[str, Any]] = None,
        json_body: Optional[dict[str, Any]] = None,
        idempotency_key: Optional[str] = None,
    ) -> dict[str, Any]:
        if api_key:
            await self.limiter.acquire(api_key)
        headers: dict[str, str] = {"Accept": "application/json"}
        if api_key:
            headers["Authorization"] = f"Bearer {api_key}"
        if idempotency_key:
            headers["Idempotency-Key"] = idempotency_key
        async with httpx.AsyncClient(timeout=12.0, transport=self.transport) as client:
            try:
                res = await client.request(
                    method, f"{self.base_url}{path}", params=params, json=json_body, headers=headers
                )
            except httpx.HTTPError as exc:
                raise TmsError(str(exc), status=0, code="NETWORK_ERROR") from exc
        if res.status_code == 429:
            retry_after = res.headers.get("Retry-After")
            wait_sec = float(retry_after) if retry_after and retry_after.isdigit() else 2.0
            await asyncio.sleep(min(wait_sec, 10.0))
            raise TmsError("TMS rate limited", status=429, code="RATE_LIMITED")
        data = res.json() if res.content else {}
        if res.status_code >= 400:
            err = (data or {}).get("error") or {}
            raise TmsError(
                err.get("message") or f"HTTP {res.status_code}",
                status=res.status_code,
                code=err.get("code") or f"HTTP_{res.status_code}",
            )
        return data
