"""
Shared Notion API, media download/optimization, and text helpers
used by baul/sync_blog.py and cv/sync_cv.py.

Uses only the Python standard library (optional Pillow for WebP optimization).
"""

from __future__ import annotations

import hashlib
import io
import json
import mimetypes
import os
import re
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

try:
    from PIL import Image, ImageOps
except ImportError:
    Image = None
    ImageOps = None

NOTION_API_BASE = "https://api.notion.com/v1"
WEBP_QUALITY = 80
RASTER_EXTENSIONS = {".jpg", ".jpeg", ".png", ".webp"}


# ── Configuration ────────────────────────────────────────────────────────────

def load_env_file(env_path: Path) -> dict[str, str]:
    values: dict[str, str] = {}
    if not env_path.is_file():
        return values
    for raw_line in env_path.read_text(encoding="utf-8").splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, val = line.split("=", 1)
        values[key.strip()] = val.strip().strip('"').strip("'")
    return values


def get_credentials(repo_root: Path, db_env_var: str) -> tuple[str, str]:
    file_env = load_env_file(repo_root / ".env")
    token = (os.environ.get("NOTION_TOKEN") or file_env.get("NOTION_TOKEN") or "").strip()
    db_id = (os.environ.get(db_env_var) or file_env.get(db_env_var) or "").strip()
    if not token or not db_id:
        raise SystemExit(
            f"Error: NOTION_TOKEN and {db_env_var} must be set in environment variables or .env"
        )
    return token, db_id


# ── Notion HTTP Helpers ──────────────────────────────────────────────────────

def notion_request(
    token: str,
    endpoint: str,
    payload: dict | None = None,
    *,
    method: str | None = None,
    notion_version: str = "2022-06-28",
) -> dict:
    path = endpoint.lstrip("/")
    url = f"{NOTION_API_BASE}/{path}"
    data = json.dumps(payload).encode("utf-8") if payload is not None else None
    http_method = method or ("POST" if payload is not None else "GET")
    headers = {
        "Authorization": f"Bearer {token}",
        "Notion-Version": notion_version,
        "Content-Type": "application/json",
    }

    for attempt in range(4):
        req = urllib.request.Request(url, data=data, headers=headers, method=http_method)
        try:
            with urllib.request.urlopen(req, timeout=30) as resp:
                return json.loads(resp.read().decode("utf-8"))
        except urllib.error.HTTPError as exc:
            if exc.code in (429, 500, 502, 503, 504) and attempt < 3:
                retry_after = float(exc.headers.get("Retry-After", 2 ** attempt))
                time.sleep(retry_after)
                continue
            body = exc.read().decode("utf-8", errors="replace")
            raise RuntimeError(f"Notion API {http_method} {path} failed ({exc.code}): {body}") from exc
    raise RuntimeError(f"Failed request to {path}")


def query_all_pages(
    token: str,
    database_id: str,
    *,
    notion_version: str = "2022-06-28",
) -> list[dict]:
    if notion_version >= "2025-09-03":
        db_info = notion_request(token, f"databases/{database_id}", notion_version=notion_version)
        data_sources = db_info.get("data_sources") or []
        if not data_sources:
            raise RuntimeError(f"No data sources found for database {database_id}")
        query_endpoint = f"data_sources/{data_sources[0]['id']}/query"
    else:
        query_endpoint = f"databases/{database_id}/query"

    results: list[dict] = []
    cursor: str | None = None
    while True:
        payload: dict = {"page_size": 100}
        if cursor:
            payload["start_cursor"] = cursor
        resp = notion_request(token, query_endpoint, payload, notion_version=notion_version)
        results.extend(resp.get("results", []))
        if not resp.get("has_more"):
            break
        cursor = resp.get("next_cursor")
    return results


# ── Media Downloader & Optimizer ─────────────────────────────────────────────

def guess_extension(
    url_path: str,
    content_type: str | None = None,
    *,
    fallback: str = ".bin",
) -> str:
    ext = Path(urllib.parse.unquote(url_path)).suffix.lower()
    if ext and len(ext) <= 5 and re.fullmatch(r"\.[a-z0-9]+", ext):
        return ".jpg" if ext == ".jpeg" else ext
    if content_type:
        guessed = mimetypes.guess_extension(content_type.split(";")[0].strip().lower())
        if guessed:
            return ".jpg" if guessed == ".jpe" else guessed
    return fallback


def optimize_to_webp(
    data: bytes,
    max_width: int,
    *,
    quality: int = WEBP_QUALITY,
) -> bytes | None:
    """
    Re-encode raster image bytes to resized, EXIF-oriented WebP.
    Returns None if Pillow is unavailable or the image is animated/unsupported.
    """
    if Image is None or ImageOps is None:
        return None
    try:
        with Image.open(io.BytesIO(data)) as img:
            if getattr(img, "is_animated", False):
                return None
            img = ImageOps.exif_transpose(img)
            if img.mode in ("RGBA", "LA") or (img.mode == "P" and "transparency" in img.info):
                img = img.convert("RGBA")
            elif img.mode != "RGB":
                img = img.convert("RGB")
            if img.width > max_width:
                ratio = max_width / img.width
                img = img.resize((max_width, max(1, round(img.height * ratio))), Image.Resampling.LANCZOS)
            buf = io.BytesIO()
            img.save(buf, format="WEBP", quality=quality, method=6)
            return buf.getvalue()
    except Exception:
        return None


def download_notion_file(
    url: str,
    prefix: str,
    owner_id: str,
    media_dir: Path,
    active_files: set[str],
    *,
    max_width: int = 1600,
    hash_len: int = 10,
    fallback_ext: str = ".jpg",
    raw_name: str = "",
    user_agent: str = "Mozilla/5.0 (NotionSync)",
) -> str:
    """
    Download a Notion-hosted file using a deterministic filename derived from
    its stable S3 object path. Optimizes raster images to WebP when Pillow is
    installed. Returns a relative path like 'media/cover-1a2b3c4d-9f8e7d6c.webp'.
    """
    media_dir.mkdir(parents=True, exist_ok=True)
    parsed = urllib.parse.urlparse(url)
    stable_hash = hashlib.sha256(parsed.path.encode("utf-8")).hexdigest()[:hash_len]
    short_owner = owner_id.replace("-", "").lower()[:8]
    base_stem = f"{prefix}-{short_owner}-{stable_hash}"

    webp_path = media_dir / f"{base_stem}.webp"
    if webp_path.is_file():
        active_files.add(webp_path.name)
        return f"media/{webp_path.name}"

    for existing in media_dir.glob(f"{base_stem}.*"):
        active_files.add(existing.name)
        return f"media/{existing.name}"

    req = urllib.request.Request(url, headers={"User-Agent": user_agent})
    with urllib.request.urlopen(req, timeout=60) as resp:
        data = resp.read()
        content_type = resp.headers.get("Content-Type", "")

    ext = guess_extension(parsed.path, content_type, fallback="")
    if not ext:
        ext = Path(raw_name).suffix.lower() or fallback_ext

    if ext in RASTER_EXTENSIONS:
        webp_bytes = optimize_to_webp(data, max_width)
        if webp_bytes is not None:
            webp_path.write_bytes(webp_bytes)
            active_files.add(webp_path.name)
            return f"media/{webp_path.name}"

    filename = f"{base_stem}{ext}"
    (media_dir / filename).write_bytes(data)
    active_files.add(filename)
    return f"media/{filename}"


def cleanup_orphaned_media(media_dir: Path, active_files: set[str]) -> int:
    if not media_dir.is_dir():
        return 0
    removed = 0
    for path in media_dir.iterdir():
        if path.is_file() and path.name not in active_files and not path.name.startswith("."):
            path.unlink()
            removed += 1
    return removed


# ── Text & ID Helpers ────────────────────────────────────────────────────────

def normalize_uuid(raw_id: str) -> str:
    return raw_id.replace("-", "").lower()


def plain_text(rich_text: list[dict] | None) -> str:
    return "".join(part.get("plain_text", "") for part in (rich_text or []))


def extract_notion_page_id(url: str) -> str | None:
    if not url:
        return None
    parsed = urllib.parse.urlparse(url)
    host = (parsed.hostname or "").lower()
    if host not in {"www.notion.so", "notion.so", "app.notion.com"} and not host.endswith(".notion.site"):
        return None
    match = re.search(
        r"([0-9a-fA-F]{32}|[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})$",
        parsed.path,
    )
    return normalize_uuid(match.group(1)) if match else None
