#!/usr/bin/env python3
"""
Sync CV entries from a Notion database into static JSON (cv/cv.json)
and downloaded media/certificates (cv/media/).

Zero external dependencies beyond the Python standard library
(optional Pillow for optimizing downloaded raster images to WebP).

Environment variables (or .env at repo root):
  NOTION_TOKEN        - Notion internal integration token
  NOTION_DATABASE_CV  - Notion CV database ID
"""

from __future__ import annotations

import hashlib
import html
import io
import json
import mimetypes
import os
import re
import sys
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

try:
    from PIL import Image, ImageOps
except ImportError:
    Image = None
    ImageOps = None

CV_DIR = Path(__file__).resolve().parent
REPO_ROOT = CV_DIR.parent
DATA_FILE = CV_DIR / "cv.json"
MEDIA_DIR = CV_DIR / "media"

NOTION_API_BASE = "https://api.notion.com/v1"
NOTION_VERSION = "2022-06-28"
LISTED_STATES = {"listed"}
WEBP_QUALITY = 80
MAX_IMAGE_WIDTH = 1600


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


def get_credentials() -> tuple[str, str]:
    file_env = load_env_file(REPO_ROOT / ".env")
    token = (os.environ.get("NOTION_TOKEN") or file_env.get("NOTION_TOKEN") or "").strip()
    db_id = (os.environ.get("NOTION_DATABASE_CV") or file_env.get("NOTION_DATABASE_CV") or "").strip()
    if not token or not db_id:
        raise SystemExit(
            "Error: NOTION_TOKEN and NOTION_DATABASE_CV must be set in environment variables or .env"
        )
    return token, db_id


# ── Notion HTTP Helpers ──────────────────────────────────────────────────────

def notion_request(
    method: str,
    endpoint: str,
    token: str,
    payload: dict | None = None,
) -> dict:
    url = f"{NOTION_API_BASE}/{endpoint.lstrip('/')}"
    data = json.dumps(payload).encode("utf-8") if payload is not None else None
    req = urllib.request.Request(
        url,
        data=data,
        method=method,
        headers={
            "Authorization": f"Bearer {token}",
            "Notion-Version": NOTION_VERSION,
            "Content-Type": "application/json",
        },
    )
    try:
        with urllib.request.urlopen(req, timeout=30) as resp:
            return json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        body = exc.read().decode("utf-8", errors="replace")
        raise RuntimeError(f"Notion API {method} {endpoint} failed ({exc.code}): {body}") from exc


def query_all_pages(token: str, database_id: str) -> list[dict]:
    results: list[dict] = []
    cursor: str | None = None
    while True:
        payload: dict = {"page_size": 100}
        if cursor:
            payload["start_cursor"] = cursor
        resp = notion_request("POST", f"databases/{database_id}/query", token, payload)
        results.extend(resp.get("results", []))
        if not resp.get("has_more"):
            break
        cursor = resp.get("next_cursor")
    return results


# ── Media Downloading ────────────────────────────────────────────────────────

def sanitize_filename(name: str, fallback: str) -> str:
    stem, ext = os.path.splitext(name)
    clean_stem = re.sub(r"[^a-zA-Z0-9._-]+", "-", stem).strip("-._") or fallback
    clean_ext = re.sub(r"[^a-zA-Z0-9.]+", "", ext).lower()
    return f"{clean_stem}{clean_ext}"


def guess_extension(url: str, content_type: str | None) -> str:
    path = urllib.parse.urlparse(url).path
    ext = Path(path).suffix.lower()
    if ext and len(ext) <= 5 and re.fullmatch(r"\.[a-z0-9]+", ext):
        return ".jpg" if ext == ".jpeg" else ext
    if content_type:
        mime = content_type.split(";")[0].strip().lower()
        guessed = mimetypes.guess_extension(mime) or ""
        if guessed == ".jpe":
            return ".jpg"
        if guessed:
            return guessed
    return ".bin"


def optimize_image_to_webp(data: bytes, max_width: int) -> bytes | None:
    if Image is None:
        return None
    try:
        with Image.open(io.BytesIO(data)) as img:
            img = ImageOps.exif_transpose(img)
            if img.mode in ("RGBA", "LA") or (img.mode == "P" and "transparency" in img.info):
                img = img.convert("RGBA")
            elif img.mode != "RGB":
                img = img.convert("RGB")
            if img.width > max_width:
                ratio = max_width / img.width
                img = img.resize((max_width, max(1, round(img.height * ratio))), Image.Resampling.LANCZOS)
            buf = io.BytesIO()
            img.save(buf, format="WEBP", quality=WEBP_QUALITY, method=6)
            return buf.getvalue()
    except Exception as exc:
        print(f"  Warning: WebP optimization skipped ({exc}).", file=sys.stderr)
        return None


def download_notion_file(
    url: str,
    prefix: str,
    owner_id: str,
    raw_name: str,
    active_files: set[str],
) -> str:
    """
    Download a signed Notion file locally into cv/media/.
    Returns the path relative to cv/ (e.g. 'media/cert-1a2b3c4d-9f8e7d6c.pdf').
    """
    MEDIA_DIR.mkdir(parents=True, exist_ok=True)
    short_owner = owner_id.replace("-", "").lower()[:8]
    url_hash = hashlib.sha256(urllib.parse.urlparse(url).path.encode("utf-8")).hexdigest()[:8]

    existing = list(MEDIA_DIR.glob(f"{prefix}-{short_owner}-{url_hash}*"))
    if existing:
        active_files.add(existing[0].name)
        return f"media/{existing[0].name}"

    req = urllib.request.Request(url, headers={"User-Agent": "cv-sync/1.0"})
    with urllib.request.urlopen(req, timeout=60) as resp:
        data = resp.read()
        content_type = resp.headers.get("Content-Type", "")

    ext = guess_extension(url, content_type)
    if not ext or ext == ".bin":
        ext = Path(raw_name).suffix.lower() or ".bin"

    base_stem = f"{prefix}-{short_owner}-{url_hash}"
    if ext in {".jpg", ".jpeg", ".png", ".webp"}:
        webp_bytes = optimize_image_to_webp(data, MAX_IMAGE_WIDTH)
        if webp_bytes is not None:
            filename = f"{base_stem}.webp"
            (MEDIA_DIR / filename).write_bytes(webp_bytes)
            active_files.add(filename)
            return f"media/{filename}"

    filename = f"{base_stem}{ext}"
    (MEDIA_DIR / filename).write_bytes(data)
    active_files.add(filename)
    return f"media/{filename}"


def resolve_files_property(
    prop: dict | None,
    prefix: str,
    owner_id: str,
    active_files: set[str],
) -> list[dict]:
    if not prop or prop.get("type") != "files":
        return []
    items: list[dict] = []
    for fobj in prop.get("files") or []:
        name = (fobj.get("name") or "").strip()
        ftype = fobj.get("type")
        url: str | None = None
        if ftype == "file":
            raw_url = (fobj.get("file") or {}).get("url")
            if raw_url:
                url = download_notion_file(raw_url, prefix, owner_id, name, active_files)
        elif ftype == "external":
            url = (fobj.get("external") or {}).get("url")
        if url:
            items.append({"name": name or Path(url).name, "url": url})
    return items


def cleanup_orphaned_media(active_files: set[str]) -> int:
    if not MEDIA_DIR.is_dir():
        return 0
    removed = 0
    for path in MEDIA_DIR.iterdir():
        if path.is_file() and path.name not in active_files and not path.name.startswith("."):
            path.unlink()
            removed += 1
    return removed


# ── Property & Rich Text Helpers ─────────────────────────────────────────────

def plain_text(rich_text: list[dict] | None) -> str:
    return "".join(part.get("plain_text", "") for part in (rich_text or []))


def rich_text_to_html(rich_text: list[dict] | None) -> str:
    parts: list[str] = []
    for part in rich_text or []:
        text = part.get("plain_text", "")
        if not text:
            continue
        escaped = html.escape(text).replace("\n", "<br>")
        ann = part.get("annotations") or {}
        if ann.get("code"):
            escaped = f"<code>{escaped}</code>"
        if ann.get("bold"):
            escaped = f"<strong>{escaped}</strong>"
        if ann.get("italic"):
            escaped = f"<em>{escaped}</em>"
        if ann.get("strikethrough"):
            escaped = f"<s>{escaped}</s>"
        if ann.get("underline"):
            escaped = f"<u>{escaped}</u>"

        href = part.get("href")
        if not href and part.get("type") == "text":
            href = ((part.get("text") or {}).get("link") or {}).get("url")
        if href and not href.startswith("/"):
            safe_href = html.escape(href, quote=True)
            escaped = f'<a href="{safe_href}" target="_blank" rel="noopener noreferrer">{escaped}</a>'
        parts.append(escaped)
    return "".join(parts)


def get_title_from_page(page: dict) -> str:
    props = page.get("properties") or {}
    for prop in props.values():
        if prop.get("type") == "title":
            return plain_text(prop.get("title")).strip()
    return ""


def get_prop_text(props: dict, name: str) -> str:
    prop = props.get(name)
    if not prop:
        return ""
    ptype = prop.get("type")
    if ptype == "title":
        return plain_text(prop.get("title")).strip()
    if ptype == "rich_text":
        return plain_text(prop.get("rich_text")).strip()
    if ptype == "select":
        sel = prop.get("select")
        return (sel.get("name") or "").strip() if sel else ""
    if ptype == "multi_select":
        return ", ".join((o.get("name") or "").strip() for o in (prop.get("multi_select") or []) if o.get("name"))
    if ptype == "url":
        return (prop.get("url") or "").strip()
    if ptype == "number":
        num = prop.get("number")
        return "" if num is None else str(num)
    return ""


def get_prop_html(props: dict, name: str) -> str:
    prop = props.get(name)
    if not prop:
        return ""
    ptype = prop.get("type")
    if ptype == "rich_text":
        return rich_text_to_html(prop.get("rich_text")).strip()
    if ptype == "title":
        return rich_text_to_html(prop.get("title")).strip()
    return html.escape(get_prop_text(props, name))


# ── Relation Resolution (Companies) ──────────────────────────────────────────

def resolve_relation_pages(
    token: str,
    prop: dict | None,
    cache: dict[str, dict | None],
    warned_ids: set[str],
    active_files: set[str],
) -> list[dict]:
    if not prop or prop.get("type") != "relation":
        return []
    resolved: list[dict] = []
    for rel in prop.get("relation") or []:
        rel_id = rel.get("id")
        if not rel_id:
            continue
        if rel_id not in cache:
            try:
                page = notion_request("GET", f"pages/{rel_id}", token)
                name = get_title_from_page(page)
                icon_url: str | None = None
                icon = page.get("icon") or {}
                if icon.get("type") == "file":
                    raw_icon = (icon.get("file") or {}).get("url")
                    if raw_icon:
                        icon_url = download_notion_file(raw_icon, "logo", rel_id, name, active_files)
                elif icon.get("type") == "external":
                    icon_url = (icon.get("external") or {}).get("url")
                cache[rel_id] = {"id": rel_id, "name": name, "logo": icon_url}
            except RuntimeError as exc:
                cache[rel_id] = {"id": rel_id, "name": "", "logo": None}
                if rel_id not in warned_ids:
                    warned_ids.add(rel_id)
                    print(
                        f"  Warning: Could not resolve related page {rel_id}. "
                        f"Make sure your Notion integration is connected to the related database. ({exc})",
                        file=sys.stderr,
                    )
        item = cache[rel_id]
        if item:
            resolved.append(item)
    return resolved


# ── Entry Builder ────────────────────────────────────────────────────────────

def build_entry(
    token: str,
    page: dict,
    relation_cache: dict[str, dict | None],
    warned_ids: set[str],
    active_files: set[str],
) -> dict:
    props = page.get("properties") or {}
    page_id = page["id"]

    date_obj = (props.get("date") or {}).get("date") or {}
    companies = resolve_relation_pages(token, props.get("company"), relation_cache, warned_ids, active_files)

    return {
        "id": page_id,
        "title": get_prop_text(props, "title") or "Untitled",
        "title_es": get_prop_text(props, "title (ES)"),
        "section": get_prop_text(props, "section").lower(),
        "status": get_prop_text(props, "status").lower(),
        "company": companies,
        "city": get_prop_text(props, "city"),
        "date_start": date_obj.get("start"),
        "date_end": date_obj.get("end"),
        "duration": get_prop_text(props, "duration"),
        "score": get_prop_text(props, "score"),
        "prize": get_prop_text(props, "prize"),
        "field": get_prop_text(props, "field"),
        "web": get_prop_text(props, "web") or None,
        "description": get_prop_html(props, "description"),
        "description_es": get_prop_html(props, "description (ES)"),
        "activities": get_prop_html(props, "activities"),
        "certificate": resolve_files_property(props.get("certificate"), "cert", page_id, active_files),
        "media": resolve_files_property(props.get("media"), "media", page_id, active_files),
        "last_edited": page.get("last_edited_time"),
    }


def main() -> None:
    token, db_id = get_credentials()
    print("Querying Notion CV database...")
    pages = query_all_pages(token, db_id)

    listed_pages = []
    for page in pages:
        props = page.get("properties") or {}
        status = get_prop_text(props, "status").lower()
        if status in LISTED_STATES:
            listed_pages.append(page)
    skipped = len(pages) - len(listed_pages)

    relation_cache: dict[str, dict | None] = {}
    warned_ids: set[str] = set()
    active_files: set[str] = set()

    entries = [
        build_entry(token, page, relation_cache, warned_ids, active_files)
        for page in listed_pages
    ]

    # Sort by section, then most recent date first (undated last), then title
    entries.sort(
        key=lambda e: (
            e["section"] or "zzz",
            0 if e["date_start"] else 1,
            "".join(chr(255 - ord(c)) for c in (e["date_start"] or "")),
            e["title"].lower(),
        )
    )

    removed_media = cleanup_orphaned_media(active_files)

    DATA_FILE.parent.mkdir(parents=True, exist_ok=True)
    payload = {
        "entries": entries,
    }
    new_json = json.dumps(payload, ensure_ascii=False, indent=2) + "\n"

    if DATA_FILE.is_file() and DATA_FILE.read_text(encoding="utf-8") == new_json:
        print(
            f"No changes in cv.json ({len(entries)} listed, {skipped} unlisted skipped, "
            f"{len(active_files)} local media files)."
        )
    else:
        DATA_FILE.write_text(new_json, encoding="utf-8")
        print(
            f"Wrote {DATA_FILE.relative_to(REPO_ROOT)}: {len(entries)} listed entries "
            f"({skipped} unlisted skipped, {len(active_files)} local media files, "
            f"{removed_media} orphaned media removed)."
        )


if __name__ == "__main__":
    main()
