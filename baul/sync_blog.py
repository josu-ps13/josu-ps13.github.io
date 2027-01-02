#!/usr/bin/env python3
"""
Sync published posts from the Notion 'Baúl de Demóstenes' database
into static JSON (baul/posts.json) and local media (baul/media/).

Uses only the Python standard library so it runs anywhere (local macOS
or GitHub Actions) without extra dependencies.
"""

from __future__ import annotations

import hashlib
import html
import io
import json
import mimetypes
import os
import re
import time
import unicodedata
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

try:
    from PIL import Image, ImageOps
except ImportError:
    Image = None
    ImageOps = None

BLOG_DIR = Path(__file__).resolve().parent
REPO_ROOT = BLOG_DIR.parent
DATA_FILE = BLOG_DIR / "posts.json"
MEDIA_DIR = BLOG_DIR / "media"

NOTION_API_BASE = "https://api.notion.com/v1"
NOTION_VERSION = "2022-06-28"
PUBLISHED_STATES = {"published", "pin"}
UNLISTED_STATES = {"unlisted"}
EXPORTED_STATES = PUBLISHED_STATES | UNLISTED_STATES
WEBP_QUALITY = 80
MAX_IMAGE_WIDTH = {"cover": 1600, "img": 1200}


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
    db_id = (os.environ.get("NOTION_DATABASE_BLOG") or file_env.get("NOTION_DATABASE_BLOG") or "").strip()
    if not token or not db_id:
        raise SystemExit(
            "Error: NOTION_TOKEN and NOTION_DATABASE_BLOG must be set in environment variables or .env"
        )
    return token, db_id


# ── Notion HTTP Helpers ──────────────────────────────────────────────────────

def notion_request(token: str, path: str, payload: dict | None = None) -> dict:
    url = f"{NOTION_API_BASE}/{path}"
    data = json.dumps(payload).encode("utf-8") if payload is not None else None
    headers = {
        "Authorization": f"Bearer {token}",
        "Notion-Version": NOTION_VERSION,
        "Content-Type": "application/json",
    }
    method = "POST" if payload is not None else "GET"

    for attempt in range(4):
        req = urllib.request.Request(url, data=data, headers=headers, method=method)
        try:
            with urllib.request.urlopen(req, timeout=30) as resp:
                return json.loads(resp.read().decode("utf-8"))
        except urllib.error.HTTPError as err:
            if err.code in (429, 500, 502, 503, 504) and attempt < 3:
                retry_after = float(err.headers.get("Retry-After", 2 ** attempt))
                time.sleep(retry_after)
                continue
            body = err.read().decode("utf-8", errors="replace")
            raise SystemExit(f"Notion API error ({err.code}) on {path}: {body}") from err
    raise SystemExit(f"Failed request to {path}")

def fetch_database_info(token: str, db_id: str) -> dict:
    return notion_request(token, f"databases/{db_id}")


def query_all_pages(token: str, db_id: str) -> list[dict]:
    pages: list[dict] = []
    cursor: str | None = None
    while True:
        payload: dict = {"page_size": 100}
        if cursor:
            payload["start_cursor"] = cursor
        res = notion_request(token, f"databases/{db_id}/query", payload)
        pages.extend(res.get("results", []))
        if not res.get("has_more"):
            break
        cursor = res.get("next_cursor")
    return pages


def fetch_block_children(token: str, block_id: str) -> list[dict]:
    blocks: list[dict] = []
    cursor: str | None = None
    while True:
        query = "?page_size=100" + (f"&start_cursor={cursor}" if cursor else "")
        res = notion_request(token, f"blocks/{block_id}/children{query}")
        blocks.extend(res.get("results", []))
        if not res.get("has_more"):
            break
        cursor = res.get("next_cursor")
    return blocks


# ── Media Downloader ─────────────────────────────────────────────────────────

def guess_extension(url_path: str, content_type: str | None = None) -> str:
    ext = Path(urllib.parse.unquote(url_path)).suffix.lower()
    if ext in {".jpg", ".jpeg", ".png", ".webp", ".gif", ".svg", ".avif"}:
        return ".jpg" if ext == ".jpeg" else ext
    if content_type:
        guessed = mimetypes.guess_extension(content_type.split(";")[0].strip())
        if guessed:
            return ".jpg" if guessed == ".jpe" else guessed
    return ".jpg"


def optimize_to_webp(data: bytes, max_width: int) -> bytes | None:
    """
    Re-encode raster image bytes to resized, EXIF-oriented WebP.
    Returns None if Pillow is unavailable or the image is SVG/animated.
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
                new_height = round(img.height * (max_width / img.width))
                img = img.resize((max_width, new_height), Image.Resampling.LANCZOS)
            out = io.BytesIO()
            img.save(out, format="WEBP", quality=WEBP_QUALITY, method=6)
            return out.getvalue()
    except Exception:
        return None


def download_notion_file(url: str, prefix: str, owner_id: str, active_files: set[str]) -> str:
    """
    Download a Notion-hosted file (whose signed S3 query string expires in 1h)
    using a deterministic filename derived from its stable S3 object path.
    Optimizes raster images to WebP when Pillow is installed.
    Returns the path relative to baul/ (e.g. 'media/cover-1a2b3c4d-9f8e7d6c.webp').
    """
    MEDIA_DIR.mkdir(parents=True, exist_ok=True)
    parsed = urllib.parse.urlparse(url)
    stable_hash = hashlib.sha256(parsed.path.encode("utf-8")).hexdigest()[:10]
    short_id = owner_id.replace("-", "")[:8]
    initial_ext = guess_extension(parsed.path)
    base_stem = f"{prefix}-{short_id}-{stable_hash}"

    webp_path = MEDIA_DIR / f"{base_stem}.webp"
    if webp_path.is_file():
        active_files.add(webp_path.name)
        return f"media/{webp_path.name}"

    for existing in MEDIA_DIR.glob(f"{base_stem}.*"):
        active_files.add(existing.name)
        return f"media/{existing.name}"

    req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0 (NotionBlogSync)"})
    with urllib.request.urlopen(req, timeout=45) as resp:
        content_type = resp.headers.get("Content-Type")
        data = resp.read()

    ext = (
        guess_extension(parsed.path, content_type)
        if initial_ext == ".jpg" and not Path(parsed.path).suffix
        else initial_ext
    )

    if ext != ".svg":
        webp_bytes = optimize_to_webp(data, MAX_IMAGE_WIDTH.get(prefix, 1600))
        if webp_bytes is not None:
            webp_path.write_bytes(webp_bytes)
            active_files.add(webp_path.name)
            return f"media/{webp_path.name}"

    filename = f"{base_stem}{ext}"
    (MEDIA_DIR / filename).write_bytes(data)
    active_files.add(filename)
    return f"media/{filename}"


def resolve_file_object(
    file_obj: dict | None,
    prefix: str,
    owner_id: str,
    active_files: set[str],
) -> str | None:
    if not file_obj:
        return None
    ftype = file_obj.get("type")
    if ftype == "file":
        url = (file_obj.get("file") or {}).get("url")
        return download_notion_file(url, prefix, owner_id, active_files) if url else None
    if ftype == "external":
        ext_url = (file_obj.get("external") or {}).get("url")
        if ext_url and "://app.notion.com/images/" in ext_url:
            ext_url = ext_url.replace("://app.notion.com/images/", "://www.notion.so/images/")
        return ext_url
    return None


# ── Rich Text & HTML Conversion ──────────────────────────────────────────────

def normalize_uuid(raw_id: str) -> str:
    return raw_id.replace("-", "").lower()


def slugify(text: str, fallback: str) -> str:
    normalized = unicodedata.normalize("NFKD", text)
    ascii_text = normalized.encode("ascii", "ignore").decode("ascii").lower()
    slug = re.sub(r"[^a-z0-9]+", "-", ascii_text).strip("-")
    return slug or fallback


def plain_text(rich_text: list[dict]) -> str:
    return "".join(span.get("plain_text", "") for span in rich_text)


def resolve_span_link(span: dict, id_to_slug: dict[str, str]) -> tuple[str | None, str | None]:
    """
    Resolve a rich_text span's link or page mention into (href, internal_slug).
    - Mentions/links to another active post return ('?post=<slug>', '<slug>').
    - Mentions/links to private/unpublished Notion workspace pages return (None, None).
    - External URLs return (href, None).
    """
    mention = span.get("mention") or {}
    if span.get("type") == "mention" and mention.get("type") == "page":
        target_id = normalize_uuid((mention.get("page") or {}).get("id", ""))
        slug = id_to_slug.get(target_id)
        return (f"?post={slug}", slug) if slug else (None, None)

    href = span.get("href") or ((span.get("text") or {}).get("link") or {}).get("url")
    if not href:
        return None, None

    parsed = urllib.parse.urlparse(href)
    is_notion_url = parsed.netloc.endswith(("notion.so", "notion.site", "notion.com")) or href.startswith("/")
    if is_notion_url:
        compact = parsed.path.replace("-", "").lower()
        for candidate_id in re.findall(r"[0-9a-f]{32}", compact):
            slug = id_to_slug.get(candidate_id)
            if slug:
                return f"?post={slug}", slug
        if parsed.netloc == "app.notion.com":
            return None, None

    return href, None


def rich_text_to_html(rich_text: list[dict], id_to_slug: dict[str, str]) -> str:
    parts: list[str] = []
    for span in rich_text:
        raw = span.get("plain_text", "")
        if not raw:
            continue
        text = html.escape(raw).replace("\n", "<br>")
        ann = span.get("annotations") or {}

        if ann.get("code"):
            text = f"<code>{text}</code>"
        if ann.get("bold"):
            text = f"<strong>{text}</strong>"
        if ann.get("italic"):
            text = f"<em>{text}</em>"
        if ann.get("strikethrough"):
            text = f"<del>{text}</del>"
        if ann.get("underline"):
            text = f"<u>{text}</u>"

        href, internal_slug = resolve_span_link(span, id_to_slug)
        if href:
            safe_href = html.escape(href, quote=True)
            if internal_slug:
                safe_slug = html.escape(internal_slug, quote=True)
                text = f'<a href="{safe_href}" data-post-slug="{safe_slug}">{text}</a>'
            else:
                text = f'<a href="{safe_href}" target="_blank" rel="noopener noreferrer">{text}</a>'

        parts.append(text)
    return "".join(parts)


def blocks_to_html(
    raw_blocks: list[dict],
    id_to_slug: dict[str, str],
    active_files: set[str],
) -> tuple[str, str]:
    """Convert Notion blocks into (rendered_html, plain_text_body)."""
    html_parts: list[str] = []
    plain_parts: list[str] = []
    open_list_tag: str | None = None

    def close_list() -> None:
        nonlocal open_list_tag
        if open_list_tag:
            html_parts.append(f"</{open_list_tag}>")
            open_list_tag = None

    for block in raw_blocks:
        btype = block.get("type", "")
        bdata = block.get(btype) or {}

        if btype not in {"bulleted_list_item", "numbered_list_item"}:
            close_list()

        if btype == "paragraph":
            rt = bdata.get("rich_text", [])
            txt = plain_text(rt).strip()
            if txt:
                plain_parts.append(txt)
                html_parts.append(f"<p>{rich_text_to_html(rt, id_to_slug)}</p>")

        elif btype in {"heading_1", "heading_2", "heading_3"}:
            level = int(btype[-1])
            rt = bdata.get("rich_text", [])
            txt = plain_text(rt).strip()
            if txt:
                plain_parts.append(txt)
                html_parts.append(f"<h{level}>{rich_text_to_html(rt, id_to_slug)}</h{level}>")

        elif btype in {"bulleted_list_item", "numbered_list_item"}:
            tag = "ul" if btype == "bulleted_list_item" else "ol"
            if open_list_tag != tag:
                close_list()
                html_parts.append(f"<{tag}>")
                open_list_tag = tag
            rt = bdata.get("rich_text", [])
            plain_parts.append(plain_text(rt).strip())
            html_parts.append(f"<li>{rich_text_to_html(rt, id_to_slug)}</li>")

        elif btype == "quote":
            rt = bdata.get("rich_text", [])
            plain_parts.append(plain_text(rt).strip())
            html_parts.append(f"<blockquote>{rich_text_to_html(rt, id_to_slug)}</blockquote>")

        elif btype == "callout":
            rt = bdata.get("rich_text", [])
            emoji = (bdata.get("icon") or {}).get("emoji", "")
            prefix_html = f'<span class="callout-icon">{html.escape(emoji)}</span> ' if emoji else ""
            plain_parts.append(plain_text(rt).strip())
            html_parts.append(
                f'<aside class="callout">{prefix_html}<div>{rich_text_to_html(rt, id_to_slug)}</div></aside>'
            )

        elif btype == "code":
            raw_code = plain_text(bdata.get("rich_text", []))
            html_parts.append(f"<pre><code>{html.escape(raw_code)}</code></pre>")

        elif btype == "divider":
            html_parts.append("<hr>")

        elif btype == "image":
            img_src = resolve_file_object(bdata, "img", block["id"], active_files)
            if img_src:
                caption_rt = bdata.get("caption", [])
                caption_txt = plain_text(caption_rt).strip()
                caption_html = rich_text_to_html(caption_rt, id_to_slug)
                alt_attr = html.escape(caption_txt, quote=True)
                safe_src = html.escape(img_src, quote=True)
                if caption_html:
                    html_parts.append(
                        f'<figure><img src="{safe_src}" alt="{alt_attr}" loading="lazy">'
                        f"<figcaption>{caption_html}</figcaption></figure>"
                    )
                else:
                    html_parts.append(f'<figure><img src="{safe_src}" alt="" loading="lazy"></figure>')

    close_list()
    return "\n".join(html_parts).strip(), " ".join(p for p in plain_parts if p).strip()


# ── Post Indexing & Extraction ───────────────────────────────────────────────

def index_published_pages(pages: list[dict]) -> tuple[list[tuple[dict, str, str, str]], dict[str, str]]:
    """
    First pass: filter published/pinned pages and assign deterministic slugs
    so cross-post Notion @mentions can be rewritten to internal blog links.
    """
    indexed: list[tuple[dict, str, str, str]] = []
    used_slugs: set[str] = set()
    id_to_slug: dict[str, str] = {}

    for page in pages:
        props = page.get("properties") or {}
        estado_obj = (props.get("estado") or {}).get("select")
        estado = (estado_obj.get("name") or "").strip().lower() if estado_obj else ""
        if estado not in EXPORTED_STATES:
            continue

        page_id = page["id"]
        short_id = normalize_uuid(page_id)[:8]
        title = plain_text((props.get("Name") or {}).get("title", [])).strip() or "Sin título"

        base_slug = slugify(title, short_id)
        slug = base_slug
        suffix = 2
        while slug in used_slugs:
            slug = f"{base_slug}-{suffix}"
            suffix += 1
        used_slugs.add(slug)

        id_to_slug[normalize_uuid(page_id)] = slug
        indexed.append((page, title, slug, estado))

    return indexed, id_to_slug


def build_post(
    token: str,
    page: dict,
    title: str,
    slug: str,
    estado: str,
    id_to_slug: dict[str, str],
    active_files: set[str],
) -> dict:
    props = page.get("properties") or {}
    page_id = page["id"]

    tipo_obj = (props.get("tipo") or {}).get("select")
    tipo = tipo_obj.get("name") if tipo_obj else None

    temas_list = (props.get("temas") or {}).get("multi_select") or []
    temas = [t["name"] for t in temas_list if t.get("name")]

    fecha_obj = (props.get("fecha") or {}).get("date")
    fecha = fecha_obj.get("start") if fecha_obj else None

    imagen_rt = (props.get("imagen") or {}).get("rich_text") or []
    imagen_text = plain_text(imagen_rt).strip() or None
    imagen_html = rich_text_to_html(imagen_rt, id_to_slug) or None

    cover_url = resolve_file_object(page.get("cover"), "cover", page_id, active_files)

    raw_blocks = fetch_block_children(token, page_id)
    content_html, body_plain = blocks_to_html(raw_blocks, id_to_slug, active_files)

    clean_excerpt = " ".join(body_plain.split())
    excerpt = (
        clean_excerpt[:190].rsplit(" ", 1)[0] + "…"
        if len(clean_excerpt) > 190
        else clean_excerpt
    )
    word_count = len(body_plain.split())
    reading_time_min = max(1, round(word_count / 200)) if word_count else 1

    return {
        "id": page_id,
        "slug": slug,
        "title": title,
        "pinned": estado == "pin",
        "estado": estado,
        "tipo": tipo,
        "temas": temas,
        "fecha": fecha,
        "cover": cover_url,
        "imagen": imagen_text,
        "imagen_html": imagen_html,
        "excerpt": excerpt,
        "reading_time_min": reading_time_min,
        "last_edited": page.get("last_edited_time"),
        "content_html": content_html,
    }


def cleanup_orphaned_media(active_files: set[str]) -> int:
    if not MEDIA_DIR.is_dir():
        return 0
    removed = 0
    for path in MEDIA_DIR.iterdir():
        if path.is_file() and path.name not in active_files and not path.name.startswith("."):
            path.unlink()
            removed += 1
    return removed


def main() -> None:
    token, db_id = get_credentials()
    print("Querying Notion database...")
    db_info = fetch_database_info(token, db_id)
    pages = query_all_pages(token, db_id)

    indexed_pages, id_to_slug = index_published_pages(pages)
    skipped = len(pages) - len(indexed_pages)
    active_files: set[str] = set()
    description_rt = db_info.get("description") or []
    description_html = rich_text_to_html(description_rt, id_to_slug).strip() or None
    posts: list[dict] = []
    unlisted: list[dict] = []
    for page, title, slug, estado in indexed_pages:
        item = build_post(token, page, title, slug, estado, id_to_slug, active_files)
        if estado in UNLISTED_STATES:
            unlisted.append(item)
        else:
            posts.append(item)
    posts.sort(
        key=lambda p: (
            0 if p["pinned"] else 1,
            0 if p["fecha"] else 1,
            "".join(chr(255 - ord(c)) for c in (p["fecha"] or "")),
            p["title"].lower(),
        )
    )
    unlisted.sort(key=lambda p: p["title"].lower())

    removed_media = cleanup_orphaned_media(active_files)

    DATA_FILE.parent.mkdir(parents=True, exist_ok=True)
    payload = {
        "description_html": description_html,
        "posts": posts,
        "unlisted": unlisted,
    }
    new_json = json.dumps(payload, ensure_ascii=False, indent=2) + "\n"

    if DATA_FILE.is_file() and DATA_FILE.read_text(encoding="utf-8") == new_json:
        print(
            f"No changes in posts.json ({len(posts)} published, {len(unlisted)} unlisted, "
            f"{skipped} hidden skipped, {len(active_files)} local media files)."
        )
    else:
        DATA_FILE.write_text(new_json, encoding="utf-8")
        print(
            f"Wrote {DATA_FILE.relative_to(REPO_ROOT)}: {len(posts)} published posts, "
            f"{len(unlisted)} unlisted ({skipped} hidden skipped, {len(active_files)} local media files, "
            f"{removed_media} orphaned media removed)."
        )


if __name__ == "__main__":
    main()
