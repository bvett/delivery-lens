"""HTTP application for version 1 simulation jobs."""

from contextlib import asynccontextmanager
from pathlib import Path
import hashlib
import json
import logging
from typing import Any, AsyncIterator
from uuid import UUID

from fastapi import FastAPI, Query, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from starlette.datastructures import Headers
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from .job_store import (
    CapacityExceeded,
    JobNotFound,
    JobStorage,
    SubmissionConflict,
)
from .scheduler import ModelScheduler
from .schemas import (
    ErrorEnvelope,
    HealthResponse,
    JobAccepted,
    JobRequest,
    JobStatus,
    OutcomePage,
)
from .settings import ServiceSettings
from .persistence.config import DatabaseConfig
from .persistence.job_store import SqliteJobStore

from ..__version__ import __version__

logger = logging.getLogger(__name__)


def _error(
    status: int, code: str, message: str, details: dict[str, object] | None = None
) -> JSONResponse:
    body = ErrorEnvelope(code=code, message=message, details=details)
    return JSONResponse(status_code=status, content=body.model_dump(mode="json"))


class BodyLimitMiddleware:
    """Buffer at most the configured request size before passing it downstream."""

    def __init__(self, app: ASGIApp, max_body_bytes: int) -> None:
        self.app = app
        self.max_body_bytes = max_body_bytes

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http" or (
            scope["method"] != "POST" or scope["path"] != "/v1/simulation-jobs"
        ):
            await self.app(scope, receive, send)
            return

        length = Headers(scope=scope).get("content-length")
        if length is not None:
            try:
                declared_size = int(length)
            except ValueError:
                await _error(422, "INVALID_INPUT", "invalid content-length header")(
                    scope, receive, send
                )
                return
            if declared_size > self.max_body_bytes:
                await _error(413, "BODY_TOO_LARGE", "request body exceeds configured limit")(
                    scope, receive, send
                )
                return

        buffered: list[Message] = []
        size = 0
        while True:
            message = await receive()
            if message["type"] == "http.disconnect":
                return
            chunk = message.get("body", b"")
            size += len(chunk)
            if size > self.max_body_bytes:
                await _error(413, "BODY_TOO_LARGE", "request body exceeds configured limit")(
                    scope, receive, send
                )
                return
            buffered.append(message)
            if not message.get("more_body", False):
                break

        cursor = 0

        async def replay_receive() -> Message:
            nonlocal cursor
            if cursor < len(buffered):
                message = buffered[cursor]
                cursor += 1
                return message
            return await receive()

        await self.app(scope, replay_receive, send)


def create_app(
    settings: ServiceSettings | None = None,
    store: JobStorage | None = None,
    database: str | Path | DatabaseConfig | None = None,
    data_dir: str | Path | None = None,
) -> FastAPI:
    settings = settings or ServiceSettings.from_environment()

    @asynccontextmanager
    async def lifespan(_app: FastAPI) -> AsyncIterator[None]:
        opened: JobStorage | None = None
        scheduler: ModelScheduler | None = None
        try:
            if store is not None:
                opened = store
            else:
                config = (
                    database
                    if isinstance(database, DatabaseConfig)
                    else DatabaseConfig.resolve("simulation", database=database, data_dir=data_dir)
                )
                opened = SqliteJobStore(config, settings)
            opened.interrupt_unfinished()
            scheduler = ModelScheduler(opened, settings)
            application.state.store = opened
            application.state.scheduler = scheduler
            application.state.startup_error = None
            yield
        except Exception as exc:
            application.state.startup_error = str(exc)
            raise
        finally:
            try:
                if scheduler is not None:
                    scheduler.close()
            finally:
                if opened is not None:
                    opened.close()

    def current_store() -> JobStorage:
        """Resolve the lifespan-owned store for each request."""
        return application.state.store

    def current_scheduler() -> ModelScheduler:
        """Resolve the scheduler only after recovery has completed."""
        return application.state.scheduler

    application = FastAPI(
        title="DeliveryLens Simulator",
        version=__version__,
        lifespan=lifespan,
    )
    application.add_middleware(BodyLimitMiddleware, max_body_bytes=settings.max_body_bytes)
    application.state.store = store
    application.state.scheduler = None
    application.state.settings = settings

    @application.exception_handler(RequestValidationError)
    async def invalid_input(_request: Request, exc: RequestValidationError) -> JSONResponse:
        issues = [{"location": list(item["loc"]), "message": item["msg"]} for item in exc.errors()]
        return _error(422, "INVALID_INPUT", "request validation failed", {"issues": issues})

    @application.exception_handler(Exception)
    async def unexpected_error(_request: Request, exc: Exception) -> JSONResponse:
        logger.exception("unexpected service error", exc_info=exc)
        return _error(500, "INTERNAL_ERROR", "unexpected service error")

    errors: dict[int | str, dict[str, Any]] = {
        404: {"model": ErrorEnvelope},
        409: {"model": ErrorEnvelope},
        413: {"model": ErrorEnvelope},
        422: {"model": ErrorEnvelope},
        429: {"model": ErrorEnvelope},
        500: {"model": ErrorEnvelope},
    }

    @application.get("/health", response_model=HealthResponse)
    def health() -> HealthResponse:
        return HealthResponse()

    @application.post(
        "/v1/simulation-jobs",
        response_model=JobAccepted,
        status_code=202,
        responses=errors,
    )
    def submit(request: JobRequest) -> JobAccepted | JSONResponse:
        if len(request.tasks) > settings.max_tasks or len(request.models) > settings.max_models:
            return _error(422, "LIMIT_EXCEEDED", "task or model count exceeds configured limit")
        try:
            fingerprint = hashlib.sha256(
                json.dumps(
                    request.model_dump(mode="json", exclude={"submission_id"}),
                    sort_keys=True,
                    separators=(",", ":"),
                    allow_nan=False,
                ).encode()
            ).hexdigest()
            job_id, created = current_store().reserve(
                len(request.models), request.submission_id, fingerprint
            )
        except SubmissionConflict as exc:
            return _error(409, "SUBMISSION_CONFLICT", str(exc))
        except CapacityExceeded:
            return _error(429, "JOB_CAPACITY", "job capacity is full")
        try:
            if created:
                current_scheduler().submit(job_id, request)
        except Exception:
            current_store().cancel(job_id)
            raise
        return JobAccepted(
            job_id=job_id,
            status=current_store().status(job_id).status,
            status_url=f"/v1/simulation-jobs/{job_id}",
        )

    @application.get("/v1/simulation-jobs/{job_id}", response_model=JobStatus, responses=errors)
    def status(job_id: UUID) -> JobStatus | JSONResponse:
        try:
            return current_store().status(job_id)
        except JobNotFound:
            return _error(404, "JOB_NOT_FOUND", "job is unknown or expired")

    @application.get(
        "/v1/simulation-jobs/{job_id}/outcomes",
        response_model=OutcomePage,
        responses=errors,
    )
    def outcomes(job_id: UUID, after: int = Query(default=0, ge=0)) -> OutcomePage | JSONResponse:
        try:
            return current_store().page(job_id, after)
        except JobNotFound:
            return _error(404, "JOB_NOT_FOUND", "job is unknown or expired")

    @application.delete(
        "/v1/simulation-jobs/{job_id}",
        response_model=JobStatus,
        status_code=202,
        responses=errors,
    )
    def cancel(job_id: UUID) -> JobStatus | JSONResponse:
        try:
            current_scheduler().cancel(job_id)
            return current_store().status(job_id)
        except JobNotFound:
            return _error(404, "JOB_NOT_FOUND", "job is unknown or expired")

    return application


app = create_app()
