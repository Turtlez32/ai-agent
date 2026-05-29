from __future__ import annotations

import json
import os
import sys
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path


def require_env(name: str) -> str:
    value = os.environ.get(name, "").strip()
    if not value:
        raise RuntimeError(f"Missing required environment variable: {name}")
    return value


def request(
    method: str,
    url: str,
    job_token: str,
    payload: dict | None = None,
    content_type: str = "application/json",
) -> dict | list | None:
    headers = {
        "JOB-TOKEN": job_token,
    }
    data = None

    if payload is not None:
        headers["Content-Type"] = content_type
        data = json.dumps(payload).encode("utf-8")

    req = urllib.request.Request(url, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req) as response:
            body = response.read().decode("utf-8").strip()
            if not body:
                return None
            return json.loads(body)
    except urllib.error.HTTPError as exc:
        body = exc.read().decode("utf-8", errors="replace")
        raise RuntimeError(f"{method} {url} failed: {exc.code} {body}") from exc


def upload_file(upload_url: str, file_path: Path, job_token: str) -> None:
    req = urllib.request.Request(
        upload_url,
        data=file_path.read_bytes(),
        headers={"JOB-TOKEN": job_token},
        method="PUT",
    )
    try:
        with urllib.request.urlopen(req):
            return
    except urllib.error.HTTPError as exc:
        body = exc.read().decode("utf-8", errors="replace")
        raise RuntimeError(f"Upload failed for {file_path.name}: {exc.code} {body}") from exc


def create_or_update_release(
    api_base: str,
    project_id: str,
    tag_name: str,
    job_token: str,
    payload: dict,
) -> None:
    release_url = f"{api_base}/projects/{project_id}/releases"
    encoded_tag = urllib.parse.quote(tag_name, safe="")

    try:
        request("POST", release_url, job_token, payload)
    except RuntimeError as exc:
        if "409" not in str(exc):
            raise
        request("PUT", f"{release_url}/{encoded_tag}", job_token, payload)


def main() -> int:
    api_base = require_env("CI_API_V4_URL")
    project_id = require_env("CI_PROJECT_ID")
    project_url = require_env("CI_PROJECT_URL")
    tag_name = require_env("CI_COMMIT_TAG")
    job_token = require_env("CI_JOB_TOKEN")
    app_version = require_env("APP_VERSION")
    zip_name = require_env("ZIP_NAME")
    blockmap_name = require_env("BLOCKMAP_NAME")

    dist_dir = Path("dist")
    zip_path = dist_dir / zip_name
    blockmap_path = dist_dir / blockmap_name

    if not zip_path.exists():
        raise RuntimeError(f"Missing build artifact: {zip_path}")
    if not blockmap_path.exists():
        raise RuntimeError(f"Missing build artifact: {blockmap_path}")

    package_name = "agentdesk"
    package_base = (
        f"{api_base}/projects/{project_id}/packages/generic/"
        f"{package_name}/{urllib.parse.quote(tag_name, safe='')}"
    )

    upload_file(f"{package_base}/{urllib.parse.quote(zip_name, safe='')}", zip_path, job_token)
    upload_file(
        f"{package_base}/{urllib.parse.quote(blockmap_name, safe='')}",
        blockmap_path,
        job_token,
    )

    zip_download_url = (
        f"{project_url}/-/packages/generic/{package_name}/"
        f"{urllib.parse.quote(tag_name, safe='')}/{urllib.parse.quote(zip_name, safe='')}"
    )
    blockmap_download_url = (
        f"{project_url}/-/packages/generic/{package_name}/"
        f"{urllib.parse.quote(tag_name, safe='')}/{urllib.parse.quote(blockmap_name, safe='')}"
    )

    release_payload = {
        "name": f"AgentDesk {tag_name}",
        "tag_name": tag_name,
        "description": (
            f"AgentDesk desktop release for tag `{tag_name}`.\n\n"
            f"- App version: `{app_version}`\n"
            f"- Platform: `macOS arm64`\n"
            f"- Primary artifact: `{zip_name}`"
        ),
        "assets": {
            "links": [
                {
                    "name": zip_name,
                    "url": zip_download_url,
                    "link_type": "package",
                },
                {
                    "name": blockmap_name,
                    "url": blockmap_download_url,
                    "link_type": "package",
                },
            ]
        },
    }

    create_or_update_release(api_base, project_id, tag_name, job_token, release_payload)
    print(f"Published GitLab release for {tag_name}")
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except Exception as exc:
        print(str(exc), file=sys.stderr)
        raise SystemExit(1)
