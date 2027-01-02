#!/usr/bin/env python3
"""
Sync published posts from the Notion 'Baúl de Demóstenes' database
into static JSON (baul/posts.json) and local media (baul/media/).

Shared Notion API and media helpers live in scripts/sync.py.
"""

from __future__ import annotations

import html
import json
import re
import sys
import unicodedata
import urllib.parse
from pathlib import Path

BLOG_DIR = Path(__file__).resolve().parent
REPO_ROOT = BLOG_DIR.parent
sys.path.insert(0, str(REPO_ROOT / "scripts"))

from sync import (  # noqa: E402
    cleanup_orphaned_media,
    download_notion_file,
    get_credentials,
    normalize_uuid,
    notion_request,
    plain_text,
    query_all_pages,
)

DATA_FILE = BLOG_DIR / "posts.json"
MEDIA_DIR = BLOG_DIR / "media"

NOTION_VERSION = "2022-06-28"
PUBLISHED_STATES = {"published", "pin"}
UNLISTED_STATES = {"unlisted"}
EXPORTED_STATES = PUBLISHED_STATES | UNLISTED_STATES
MAX_IMAGE_WIDTH = {"cover": 1600, "img": 1200}


# ── Notion Helpers ───────────────────────────────────────────────────────────

def fetch_database_info(token: str, db_id: str) -> dict:
    return notion_request(token, f"databases/{db_id}", notion_version=NOTION_VERSION)


def fetch_block_children(token: str, block_id: str) -> list[dict]:
    blocks: list[dict] = []
    cursor: str | None = None
    while True:
        query = "?page_size=100" + (f"&start_cursor={cursor}" if cursor else "")
        res = notion_request(token, f"blocks/{block_id}/children{query}", notion_version=NOTION_VERSION)
        blocks.extend(res.get("results", []))
        if not res.get("has_more"):
            break
        cursor = res.get("next_cursor")
    return blocks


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
        if not url:
            return None
        return download_notion_file(
            url, prefix, owner_id, MEDIA_DIR, active_files,
            max_width=MAX_IMAGE_WIDTH.get(prefix, 1600),
            hash_len=10,
            fallback_ext=".jpg",
            user_agent="Mozilla/5.0 (NotionBlogSync)",
        )
    if ftype == "external":
        ext_url = (file_obj.get("external") or {}).get("url")
        if ext_url and "://app.notion.com/images/" in ext_url:
            ext_url = ext_url.replace("://app.notion.com/images/", "://www.notion.so/images/")
        return ext_url
    return None


# ── Rich Text & HTML Conversion ──────────────────────────────────────────────

def slugify(text: str, fallback: str) -> str:
    normalized = unicodedata.normalize("NFKD", text)
    ascii_text = normalized.encode("ascii", "ignore").decode("ascii").lower()
    slug = re.sub(r"[^a-z0-9]+", "-", ascii_text).strip("-")
    return slug or fallback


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
    First pass: filter published/pinned/unlisted pages and assign deterministic
    slugs so cross-post Notion @mentions can be rewritten to internal links.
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


def main() -> None:
    token, db_id = get_credentials(REPO_ROOT, "NOTION_DATABASE_BLOG")
    print("Querying Notion database...")
    db_info = fetch_database_info(token, db_id)
    pages = query_all_pages(token, db_id, notion_version=NOTION_VERSION)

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

    removed_media = cleanup_orphaned_media(MEDIA_DIR, active_files)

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
