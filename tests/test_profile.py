"""Check the actual MCP wire shapes against the optional YuE2 Studio profile."""

import json
from pathlib import Path

import anyio
import pytest
from jsonschema import Draft202012Validator, FormatChecker
from mcp import Client
from mcp.client.extension import advertise

from studio import ROOT
from studio.jobs import PROFILE
from studio.mcp import build

SCHEMA = ROOT.parent / "YuE2-Studio/specs/mcp-micro-ui-jobs/schema/micro-ui-jobs.schema.json"


@pytest.mark.skipif(not SCHEMA.exists(), reason="YuE2 reference profile is not installed.")
def test_wire_contract(jobs):
    schema = json.loads(Path(SCHEMA).read_bytes())

    def verify(name, value):
        contract = {**schema, "$ref": f"#/$defs/{name}"}
        Draft202012Validator(contract, format_checker=FormatChecker()).validate(value)

    async def run():
        host = advertise("io.modelcontextprotocol/ui", {"mimeTypes": ["text/html;profile=mcp-app"]})
        async with Client(build(jobs, "http://127.0.0.1:7863"), extensions=[host]) as client:
            for tool in (await client.list_tools()).tools:
                if PROFILE in tool.meta:
                    verify("ToolMeta", tool.meta[PROFILE])
            form = await client.call_tool("generate_speech", {})
            verify("InputNeeded", form.structured_content)
            error = await client.call_tool("job_status", {"jobId": "unknown"})
            verify("ErrorResult", error.structured_content)
            args = json.loads((ROOT / "examples/demo.json").read_bytes())
            start = await client.call_tool("generate_speech", args)
            handle = start.structured_content
            verify("JobHandle", handle)
            job = {"jobId": handle["jobId"]}
            with anyio.fail_after(5):
                while True:
                    status = (
                        await client.call_tool(handle["statusTool"], {**job, "waitMs": 2000})
                    ).structured_content
                    verify("JobStatus", status)
                    if status["state"] != "working":
                        break
                    await anyio.sleep(status["pollIntervalMs"] / 1000)
            assert status["state"] == "completed"
            result = (await client.call_tool(handle["resultTool"], job)).structured_content
            verify("JobResult", result)
            assert len(result["artifacts"]) == 4
            for artifact in result["artifacts"]:
                verify("Artifact", artifact)
            repeated = (await client.call_tool(handle["resultTool"], job)).structured_content
            assert repeated == result

    anyio.run(run)
