from __future__ import annotations

import asyncio
import os
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI, HTTPException
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles

from backend.clock import Clock, SystemClock
from backend.config import Settings, get_settings
from backend.database import Database, KVDatabase
from backend.routes import router
from backend.security import JoinRateLimiter


def create_app(
    *,
    settings: Settings | None = None,
    clock: Clock | None = None,
    db: Database | KVDatabase | None = None,
    ai_client: object | None = None,
    transcriber_client: object | None = None,
) -> FastAPI:
    cfg = settings or get_settings()
    clk: Clock = clock or SystemClock()
    if db is not None:
        database: Database | KVDatabase = db
    else:
        kv_creds = cfg.resolved_kv_credentials()
        if kv_creds is not None:
            database = KVDatabase(kv_creds[0], kv_creds[1], clock=clk, ttl_days=cfg.zubaan_ttl_days)
        else:
            database = Database(cfg.resolved_db_path(), clock=clk, ttl_days=cfg.zubaan_ttl_days)
    limiter = JoinRateLimiter(
        max_attempts=cfg.zubaan_join_rate_limit_per_minute,
        window_seconds=60,
        clock=clk,
    )

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        if os.environ.get("VERCEL"):
            try:
                yield
            finally:
                if db is None:
                    database.close()
            return

        stop_event = asyncio.Event()

        async def _cleanup_loop() -> None:
            interval = max(60, int(cfg.zubaan_cleanup_interval_seconds))
            while not stop_event.is_set():
                try:
                    await asyncio.wait_for(stop_event.wait(), timeout=interval)
                except asyncio.TimeoutError:
                    database.purge_expired()

        cleanup_task = asyncio.create_task(_cleanup_loop())
        try:
            yield
        finally:
            stop_event.set()
            cleanup_task.cancel()
            try:
                await cleanup_task
            except asyncio.CancelledError:
                pass
            if db is None:
                database.close()

    app = FastAPI(
        title="Zubaan",
        description="Turning Spoken Job Deals into Confirmed Terms.",
        version="0.1.0",
        lifespan=lifespan,
    )
    app.state.settings = cfg
    app.state.clock = clk
    app.state.db = database
    app.state.rate_limiter = limiter
    app.state.ai_client = ai_client
    app.state.transcriber_client = transcriber_client

    app.include_router(router)

    static_dir = Path(cfg.zubaan_static_dir)
    if static_dir.is_dir():
        assets_dir = static_dir / "assets"
        if assets_dir.is_dir():
            app.mount("/assets", StaticFiles(directory=str(assets_dir)), name="assets")

        index_file = static_dir / "index.html"

        @app.get("/{full_path:path}", include_in_schema=False)
        def serve_spa(full_path: str):
            if full_path.startswith("api/") or full_path == "api":
                raise HTTPException(status_code=404, detail="API endpoint not found.")
            candidate = (static_dir / full_path).resolve()
            if full_path and candidate.is_file() and str(candidate).startswith(str(static_dir.resolve())):
                return FileResponse(str(candidate))
            if index_file.is_file():
                return FileResponse(str(index_file))
            raise HTTPException(status_code=404, detail="Frontend build not found.")

    return app


app = create_app()
