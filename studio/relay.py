"""Relay stdio to the same /mcp as the desktop, including modern MCP routing headers."""

import logging

import anyio
import httpx
from mcp.client.streamable_http import streamable_http_client
from mcp.server.stdio import stdio_server
from mcp.shared.inbound import (
    MCP_METHOD_HEADER,
    MCP_NAME_HEADER,
    MCP_PROTOCOL_VERSION_HEADER,
    NAME_BEARING_METHODS,
    encode_header_value,
)
from mcp.shared.message import ClientMessageMetadata, SessionMessage
from mcp_types import PROTOCOL_VERSION_META_KEY
from mcp_types.jsonrpc import JSONRPCRequest, JSONRPCResponse


class Routing:
    def __init__(self):
        self.version = None
        self.initialize_id = None

    def to_http(self, item):
        rpc = item.message
        if not isinstance(rpc, JSONRPCRequest):
            return item
        params = rpc.params or {}
        modern = (params.get("_meta") or {}).get(PROTOCOL_VERSION_META_KEY)
        headers = {}
        if rpc.method == "initialize":
            self.initialize_id = rpc.id
        elif modern or self.version:
            headers[MCP_PROTOCOL_VERSION_HEADER] = modern or self.version
        if modern:
            headers[MCP_METHOD_HEADER] = rpc.method
            key = NAME_BEARING_METHODS.get(rpc.method)
            if key and isinstance(params.get(key), str):
                headers[MCP_NAME_HEADER] = encode_header_value(params[key])
        return SessionMessage(rpc, ClientMessageMetadata(headers=headers or None))

    def to_stdio(self, item):
        rpc = item.message
        if isinstance(rpc, JSONRPCResponse) and rpc.id == self.initialize_id:
            self.version = rpc.result.get("protocolVersion")
        return item


async def relay(endpoint: str):
    routing = Routing()
    async with (
        stdio_server() as (client_in, client_out),
        client_out,  # Signal EOF to the SDK writer when the client disconnects.
        streamable_http_client(endpoint, max_sse_event_size=None) as (server_in, server_out),
        anyio.create_task_group() as group,
    ):

        async def copy(source, destination, convert):
            async for item in source:
                if isinstance(item, Exception):
                    logging.warning("MCP transport error: %s", item)
                    continue
                await destination.send(convert(item))
            group.cancel_scope.cancel()

        async def keep_alive():
            # A quiet stdio client is still connected. Honor the actual server's timeout.
            async with httpx.AsyncClient(trust_env=False, timeout=4) as client:
                while True:
                    try:
                        response = await client.get(endpoint.removesuffix("/mcp") + "/api/health")
                        timeout = response.json().get("idle_seconds", 0)
                        if not timeout:
                            return
                    except (httpx.HTTPError, ValueError):
                        return
                    await anyio.sleep(min(30, timeout / 3))

        group.start_soon(keep_alive)
        group.start_soon(copy, server_in, client_out, routing.to_stdio)
        group.start_soon(copy, client_in, server_out, routing.to_http)
