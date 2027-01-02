# josu-ps13.github.io

Source code for the personal and academic website of **Josué Pérez Sabater** ([josu-ps13.github.io](https://josu-ps13.github.io/)), including the [**Baúl de Demóstenes**](https://josu-ps13.github.io/baul/) blog automatically synced from Notion.

Built as a lightweight, zero-dependency static site with vanilla HTML, CSS, JavaScript, and a standard-library Python sync script.

---

## Repository Structure

```
.
├── index.html                      # main personal & academic site (Home, Experience, About me)
├── style.css                       # main site styles (light & dark themes)
├── script.js                       # main site interactions & dynamic carousel loader
├── assets/
│   ├── theme.js                    # universal light/dark theme controller (follows browser)
│   ├── favicon.svg                 # light-mode favicon
│   ├── favicon-dark.svg            # dark-mode favicon
│   ├── docs/                       # CV, academic reports, posters, and certificates
│   ├── icons/                      # UI and social SVG icons
│   ├── images/                     # portraits, project thumbnails, carousel-* photos & carousel.txt
│   └── logos/                      # institution and organization logos
├── baul/
│   ├── index.html                  # standalone blog subpage ("Baúl de Demóstenes")
│   ├── style.css                   # literary/parchment blog theme & diffused cover backgrounds
│   ├── script.js                   # blog filtering, routing, and reader
│   ├── favicon.jpg                 # blog favicon & header emblem
│   ├── posts.json                  # auto-generated post metadata & HTML content
│   ├── media/                      # auto-downloaded Notion cover & inline images
│   └── sync_blog.py                # python script to sync published posts from Notion
└── .github/workflows/
    └── sync-blog.yml               # scheduled/manual Notion sync + GitHub Pages deployment
```

---

## Local Preview

Preview the site through a local HTTP server from the repository root:

```sh
python3 -m http.server 8000
```

- Main site: [http\://localhost:8000/](http://localhost:8000/)  
- Blog: [http\://localhost:8000/baul/](http://localhost:8000/baul/)

---

## Common Updates

### Adding or editing carousel photos (*About me* tab)

1. Place the image file inside `assets/images/` (e.g. `carousel-5.jpg`).  
2. Add or reorder its entry in `assets/images/carousel.txt`, following the `filename | caption` system.

### Publishing or updating blog posts (*Baúl de Demóstenes*)

Posts are managed in the Notion database:

- **`estado`**: `pin` (featured under *Destacados*), `published` (shown in the grid), `unlisted` (exported separately under `unlisted` in `posts.json` and accessible by link, e.g. from the blog top bar), or `hidden` (excluded; orphaned images in `baul/media/` are cleaned up automatically).  
- **Automatic sync**: `.github/workflows/sync-blog.yml` checks Notion every 6 hours (and can be triggered immediately from GitHub **Actions → Sync Notion & Deploy Pages → Run workflow**), committing changes only when content differs and redeploying GitHub Pages.  
- **Required GitHub Repository Secrets**: `NOTION_TOKEN` and `NOTION_DATABASE_BLOG`.

## To-do's

- Change blog background.  

---

© 2026 · Josué Pérez Sabater