"""Minimal HTTP access, injectable so tests never touch the network."""

from __future__ import annotations

import logging
from typing import Protocol

import requests

log = logging.getLogger(__name__)

USER_AGENT = "walkable-bathymetry"
TIMEOUT_S = 120


class Fetcher(Protocol):
    def get(self, url: str) -> bytes:
        """Return the body of a successful GET, or raise."""
        ...


class RequestsFetcher:
    """Fetch over HTTPS with ``requests``."""

    def __init__(self) -> None:
        self._session = requests.Session()
        self._session.headers["User-Agent"] = USER_AGENT

    def get(self, url: str) -> bytes:
        log.debug("GET %s", url)
        response = self._session.get(url, timeout=TIMEOUT_S)
        response.raise_for_status()
        return response.content
