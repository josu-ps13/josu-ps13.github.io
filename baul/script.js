// -- Constants & state --

const BLOG_TITLE = 'Baúl de Demóstenes';
const MONTHS_ES_SHORT = [
  'ene', 'feb', 'mar', 'abr', 'may', 'jun',
  'jul', 'ago', 'sep', 'oct', 'nov', 'dic',
];
const MONTHS_ES_LONG = [
  'enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio',
  'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre',
];

let allPosts = [];
let unlistedPages = [];
const activeTipos = new Set();
const activeTemas = new Set();
let activeDateDirection = null; // null | 'before' | 'after'
let activeDateIncludeExact = true;
let activeDateYear = '';
let activeDateMonth = '';
let activeSearchQuery = '';
const SORT_DIR_OPTIONS = {
  fecha: [['desc', 'reciente'], ['asc', 'antiguo']],
  longitud: [['desc', 'largo'], ['asc', 'corto']],
  titulo: [['asc', 'A'], ['desc', 'Z']],
};
let activeSortField = 'fecha'; // 'fecha' | 'longitud' | 'titulo'
const activeSortDirs = Object.fromEntries(
  Object.entries(SORT_DIR_OPTIONS).map(([field, opts]) => [field, opts[0][0]])
);
let savedIndexScrollY = 0;
let viewTransitionId = 0;
let scrollTicking = false;
let pointerDownOutsideSheet = false;

if ('scrollRestoration' in history) {
  history.scrollRestoration = 'manual';
}

// -- DOM references --

const ambientCover = document.getElementById('ambientCover');
const ambientCoverImg = document.getElementById('ambientCoverImg');
const scrollTopBar = document.getElementById('scrollTopBar');
const scrollTopBtn = document.getElementById('scrollTopBtn');
const readerScrollBar = document.getElementById('readerScrollBar');
const readerScrollBtn = document.getElementById('readerScrollBtn');
const readerScrollTopBtn = document.getElementById('readerScrollTopBtn');
const readerScrollTitle = document.getElementById('readerScrollTitle');
const indexView = document.getElementById('indexView');
const readerView = document.getElementById('readerView');
const readerSheet = document.querySelector('.reader-sheet');
const searchInput = document.getElementById('searchInput');
const searchClearBtn = document.getElementById('searchClearBtn');
const sortToggleBtn = document.getElementById('sortToggleBtn');
const sortDrawer = document.getElementById('sortDrawer');
const filtersToggleBtn = document.getElementById('filtersToggleBtn');
const filtersDrawer = document.getElementById('filtersDrawer');
const filtersActiveCount = document.getElementById('filtersActiveCount');

// -- Formatting & cover helpers --

function formatSpanishDate(isoDate, includeDay = false) {
  if (!isoDate) return '';
  const [y, m, d] = isoDate.split('-').map(Number);
  if (!y || !m || !d || !MONTHS_ES_SHORT[m - 1]) return isoDate;
  const mon = MONTHS_ES_SHORT[m - 1];
  return includeDay ? `${d} ${mon} ${y}` : `${mon} ${y}`;
}

function escapeHtml(str) {
  const div = document.createElement('div');
  div.textContent = str ?? '';
  return div.innerHTML;
}

function normalizeText(str) {
  return (str ?? '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
}

function stripHtmlToText(html) {
  if (!html) return '';
  const div = document.createElement('div');
  div.innerHTML = html.replace(/<br\s*\/?>/gi, ' ').replace(/<\/(p|div|li|h[1-6]|blockquote)>/gi, ' ');
  return (div.textContent || '').replace(/\s+/g, ' ').trim();
}

function indexPostForSearch(post) {
  const plainBody = stripHtmlToText(post.content_html);
  const plainBodyNorm = normalizeText(plainBody);
  const metaText = [post.title, post.tipo, ...(post.temas || [])].filter(Boolean).join(' ');
  post._plainBody = plainBody;
  post._plainBodyNorm = plainBodyNorm;
  post._searchText = `${normalizeText(metaText)} ${plainBodyNorm}`;
  return post;
}

function getSearchSnippet(post, normQuery) {
  if (!normQuery || !post._plainBodyNorm) return null;
  const idx = post._plainBodyNorm.indexOf(normQuery);
  if (idx === -1) return null;

  const body = post._plainBody;
  let start = Math.max(0, idx - 50);
  let end = Math.min(body.length, idx + normQuery.length + 85);

  if (start > 0) {
    const prevSpace = body.lastIndexOf(' ', start);
    if (prevSpace !== -1 && idx - prevSpace < 75) start = prevSpace + 1;
  }
  if (end < body.length) {
    const nextSpace = body.indexOf(' ', end);
    if (nextSpace !== -1 && nextSpace - end < 25) end = nextSpace;
  }

  const before = body.slice(start, idx);
  const match = body.slice(idx, idx + normQuery.length);
  const after = body.slice(idx + normQuery.length, end);
  return (
    (start > 0 ? '…' : '') +
    escapeHtml(before) +
    `<mark class="search-highlight">${escapeHtml(match)}</mark>` +
    escapeHtml(after) +
    (end < body.length ? '…' : '')
  );
}

function renderSortControls() {
  const container = document.getElementById('sortControls');
  if (!container) return;

  const fieldGroup = document.createElement('div');
  fieldGroup.className = 'date-mode-group';
  fieldGroup.setAttribute('role', 'group');
  fieldGroup.setAttribute('aria-label', 'Campo para ordenar');
  [
    ['fecha', 'fecha'],
    ['longitud', 'longitud'],
    ['titulo', 'título'],
  ].forEach(([field, label]) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    const isActive = activeSortField === field;
    btn.className = 'date-mode-btn' + (isActive ? ' active' : '');
    btn.setAttribute('aria-pressed', String(isActive));
    btn.textContent = label;
    btn.addEventListener('click', () => {
      if (activeSortField === field) return;
      activeSortField = field;
      updateCollection();
    });
    fieldGroup.appendChild(btn);
  });

  const dirGroup = document.createElement('div');
  dirGroup.className = 'date-mode-group';
  dirGroup.setAttribute('role', 'group');
  dirGroup.setAttribute('aria-label', 'Dirección de orden');
  SORT_DIR_OPTIONS[activeSortField].forEach(([dir, label]) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    const isActive = activeSortDirs[activeSortField] === dir;
    btn.className = 'date-mode-btn' + (isActive ? ' active' : '');
    btn.setAttribute('aria-pressed', String(isActive));
    btn.textContent = label;
    btn.addEventListener('click', () => {
      if (activeSortDirs[activeSortField] === dir) return;
      activeSortDirs[activeSortField] = dir;
      updateCollection();
    });
    dirGroup.appendChild(btn);
  });

  const isDefaultSort =
    activeSortField === 'fecha' && activeSortDirs.fecha === SORT_DIR_OPTIONS.fecha[0][0];
  const children = [fieldGroup, dirGroup];
  if (!isDefaultSort) {
    children.push(
      makeFilterClearButton('Restablecer orden', () => {
        activeSortField = 'fecha';
        Object.entries(SORT_DIR_OPTIONS).forEach(([field, opts]) => {
          activeSortDirs[field] = opts[0][0];
        });
        updateCollection();
      })
    );
  }
  container.replaceChildren(...children);
}

function sortPosts(posts) {
  const list = [...posts];
  const factor = activeSortDirs[activeSortField] === 'asc' ? 1 : -1;
  if (activeSortField === 'longitud') {
    return list.sort(
      (a, b) =>
        ((a.reading_time_min || 0) - (b.reading_time_min || 0)) * factor ||
        a.title.localeCompare(b.title, 'es')
    );
  }
  if (activeSortField === 'titulo') {
    return list.sort((a, b) => a.title.localeCompare(b.title, 'es') * factor);
  }
  // 'fecha' (undated posts always placed last)
  return list.sort((a, b) => {
    if (!a.fecha && !b.fecha) return a.title.localeCompare(b.title, 'es');
    if (!a.fecha) return 1;
    if (!b.fecha) return -1;
    return a.fecha.localeCompare(b.fecha) * factor || a.title.localeCompare(b.title, 'es');
  });
}

function setAmbientCover(coverUrl) {
  if (coverUrl) {
    ambientCoverImg.style.backgroundImage = `url("${encodeURI(coverUrl)}")`;
    ambientCover.classList.add('is-active');
  } else {
    ambientCover.classList.remove('is-active');
  }
}

function buildCoverMarkup(post) {
  if (post.cover) {
    return `<img src="${escapeHtml(post.cover)}" alt="${escapeHtml(post.title)}" loading="lazy" />`;
  }
  return `
    <div class="cover-placeholder" aria-hidden="true">
      <span class="cover-placeholder-glyph">✦</span>
      <span class="cover-placeholder-type">${escapeHtml(post.title)}</span>
    </div>
  `;
}

// -- Post cards & filters --

function createCardElement(post, isHighlight = false, snippetHtml = null) {
  const link = document.createElement('a');
  link.href = `?post=${encodeURIComponent(post.slug)}`;
  link.className = isHighlight ? 'highlight-card' : 'post-card';
  link.addEventListener('click', (e) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    navigateToPost(post.slug);
  });

  const coverClass = isHighlight ? 'highlight-cover-wrap' : 'post-card-cover';
  const bodyClass = isHighlight ? 'highlight-body' : 'post-card-body';
  const shortDate = formatSpanishDate(post.fecha, false);
  const metaRight = [shortDate, `${post.reading_time_min} min`].filter(Boolean).join(' · ');
  const pinBadge = isHighlight ? '<span class="pin-ribbon">Destacado</span>' : '';
  const excerptClass = snippetHtml ? 'card-excerpt has-snippet' : 'card-excerpt';
  const excerptContent = snippetHtml || escapeHtml(post.excerpt || '');

  link.innerHTML = `
    <div class="${coverClass}">
      ${pinBadge}
      ${buildCoverMarkup(post)}
    </div>
    <div class="${bodyClass}">
      <div class="card-meta">
        <span class="card-tipo">${escapeHtml(post.tipo || 'Texto')}</span>
        <span>${escapeHtml(metaRight)}</span>
      </div>
      <h3 class="card-title">${escapeHtml(post.title)}</h3>
      <p class="${excerptClass}">${excerptContent}</p>
    </div>
  `;
  return link;
}

function makeFilterPill(label, isActive, onClick) {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'filter-pill' + (isActive ? ' active' : '');
  btn.textContent = label;
  btn.addEventListener('click', onClick);
  return btn;
}

function makeFilterClearButton(label, onClick) {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'filter-clear-btn';
  btn.setAttribute('aria-label', label);
  btn.title = label;
  btn.innerHTML = '<span class="filter-clear-icon" aria-hidden="true"></span>';
  btn.addEventListener('click', onClick);
  return btn;
}

function renderFilters() {
  const tipos = Array.from(new Set(allPosts.map(p => p.tipo).filter(Boolean)));
  const temas = Array.from(new Set(allPosts.flatMap(p => p.temas || [])))
    .sort((a, b) => a.localeCompare(b, 'es'));

  const tipoChildren = tipos.map(tipo =>
    makeFilterPill(tipo, activeTipos.has(tipo), () => {
      if (activeTipos.has(tipo)) {
        activeTipos.delete(tipo);
      } else {
        activeTipos.add(tipo);
      }
      updateCollection();
    })
  );
  if (activeTipos.size > 0) {
    tipoChildren.push(
      makeFilterClearButton('Limpiar filtro de tipo', () => {
        activeTipos.clear();
        updateCollection();
      })
    );
  }
  document.getElementById('tipoFilters').replaceChildren(...tipoChildren);

  const temaChildren = temas.map(tema =>
    makeFilterPill(tema, activeTemas.has(tema), () => {
      if (activeTemas.has(tema)) {
        activeTemas.delete(tema);
      } else {
        activeTemas.add(tema);
      }
      updateCollection();
    })
  );
  if (activeTemas.size > 0) {
    temaChildren.push(
      makeFilterClearButton('Limpiar filtro de temas', () => {
        activeTemas.clear();
        updateCollection();
      })
    );
  }
  document.getElementById('temaFilters').replaceChildren(...temaChildren);

  renderDateFilter();

  const activeFilterCount = activeTipos.size + activeTemas.size + (activeDateYear ? 1 : 0);
  if (filtersActiveCount) {
    filtersActiveCount.hidden = activeFilterCount === 0;
    filtersActiveCount.textContent = activeFilterCount > 0 ? String(activeFilterCount) : '';
  }

  const hasSearch = Boolean(activeSearchQuery.trim());
  if (searchClearBtn) {
    searchClearBtn.hidden = !activeSearchQuery;
  }

  document.getElementById('filterResetBtn').hidden =
    activeFilterCount === 0 && !hasSearch;
}

function resetDateFilter() {
  activeDateDirection = null;
  activeDateIncludeExact = true;
  activeDateYear = '';
  activeDateMonth = '';
}

function renderDateFilter() {
  const container = document.getElementById('fechaFilters');
  if (!container) return;

  const years = Array.from(
    new Set(
      allPosts
        .map(p => (p.fecha ? Number(p.fecha.split('-')[0]) : null))
        .filter(Boolean)
    )
  ).sort((a, b) => b - a);

  const hasDateState =
    Boolean(activeDateYear) || activeDateDirection !== null || !activeDateIncludeExact;

  // Mode segmented control: antes / en / después
  const modeGroup = document.createElement('div');
  modeGroup.className = 'date-mode-group';
  modeGroup.setAttribute('role', 'group');
  modeGroup.setAttribute('aria-label', 'Comparación de fecha');
  const modes = [
    ['before', 'antes'],
    ['exact', 'en'],
    ['after', 'después'],
  ];
  modes.forEach(([value, label]) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    const isActive = value === 'exact' ? activeDateIncludeExact : activeDateDirection === value;
    btn.className = 'date-mode-btn'
      + (value === 'exact' ? ' is-exact' : '')
      + (isActive ? ' active' : '');
    btn.setAttribute('aria-pressed', String(isActive));
    btn.textContent = label;
    btn.addEventListener('click', () => {
      if (value === 'exact') {
        if (activeDateIncludeExact && !activeDateDirection) return;
        activeDateIncludeExact = !activeDateIncludeExact;
      } else if (activeDateDirection === value) {
        activeDateDirection = null;
        if (!activeDateIncludeExact) {
          activeDateIncludeExact = true;
        }
      } else {
        activeDateDirection = value;
      }
      updateCollection();
    });
    modeGroup.appendChild(btn);
  });

  // Year select
  const yearSelect = document.createElement('select');
  yearSelect.className = 'filter-select';
  yearSelect.setAttribute('aria-label', 'Año');
  const emptyYear = document.createElement('option');
  emptyYear.value = '';
  emptyYear.textContent = 'año';
  yearSelect.appendChild(emptyYear);
  years.forEach(y => {
    const opt = document.createElement('option');
    opt.value = String(y);
    opt.textContent = String(y);
    yearSelect.appendChild(opt);
  });
  yearSelect.value = activeDateYear;
  yearSelect.addEventListener('change', () => {
    activeDateYear = yearSelect.value;
    if (!activeDateYear) {
      activeDateMonth = '';
    }
    updateCollection();
  });

  // Month select (disabled until a year is selected)
  const monthSelect = document.createElement('select');
  monthSelect.className = 'filter-select';
  monthSelect.setAttribute('aria-label', 'Mes');
  monthSelect.disabled = !activeDateYear;
  const emptyMonth = document.createElement('option');
  emptyMonth.value = '';
  emptyMonth.textContent = 'mes';
  monthSelect.appendChild(emptyMonth);
  MONTHS_ES_LONG.forEach((name, idx) => {
    const opt = document.createElement('option');
    opt.value = String(idx + 1);
    opt.textContent = name;
    monthSelect.appendChild(opt);
  });
  monthSelect.value = activeDateYear ? activeDateMonth : '';
  monthSelect.addEventListener('change', () => {
    if (!activeDateYear) return;
    activeDateMonth = monthSelect.value;
    updateCollection();
  });

  const dateChildren = [modeGroup, yearSelect, monthSelect];
  if (hasDateState) {
    dateChildren.push(
      makeFilterClearButton('Limpiar filtro de fecha', () => {
        resetDateFilter();
        updateCollection();
      })
    );
  }
  container.replaceChildren(...dateChildren);
}

function matchesDateFilter(isoDate) {
  if (!activeDateYear) return true;
  if (!isoDate) return false;
  const [py, pm] = isoDate.split('-').map(Number);
  if (!py) return false;

  const targetYear = Number(activeDateYear);
  const targetMonth = activeDateMonth ? Number(activeDateMonth) : null;
  const postVal = targetMonth ? py * 100 + (pm || 0) : py;
  const targetVal = targetMonth ? targetYear * 100 + targetMonth : targetYear;

  if (activeDateDirection === 'before') {
    return activeDateIncludeExact ? postVal <= targetVal : postVal < targetVal;
  }
  if (activeDateDirection === 'after') {
    return activeDateIncludeExact ? postVal >= targetVal : postVal > targetVal;
  }
  return activeDateIncludeExact ? postVal === targetVal : false;
}

function renderHighlights() {
  const pinned = allPosts.filter(p => p.pinned);
  const section = document.getElementById('highlightsSection');
  if (!pinned.length) {
    section.hidden = true;
    return;
  }
  section.hidden = false;
  document.getElementById('highlightsGrid').replaceChildren(
    ...pinned.map(p => createCardElement(p, true))
  );
}

function updateCollection() {
  renderSortControls();
  renderFilters();
  const normQuery = normalizeText(activeSearchQuery.trim());
  const filtered = sortPosts(
    allPosts.filter(post => {
      if (activeTipos.size > 0 && !activeTipos.has(post.tipo)) return false;
      if (activeTemas.size > 0) {
        const postTemas = post.temas || [];
        if (![...activeTemas].every(tema => postTemas.includes(tema))) return false;
      }
      if (!matchesDateFilter(post.fecha)) return false;
      if (normQuery && !post._searchText.includes(normQuery)) return false;
      return true;
    })
  );

  document.getElementById('collectionCount').textContent =
    `${filtered.length} ${filtered.length === 1 ? 'texto' : 'textos'}`;

  document.getElementById('postsGrid').replaceChildren(
    ...filtered.map(p => createCardElement(p, false, normQuery ? getSearchSnippet(p, normQuery) : null))
  );
  document.getElementById('emptyState').hidden = filtered.length > 0;
}

// -- View transitions --

function clearClosingOverlay() {
  readerView.classList.remove('is-overlay');
  readerSheet.classList.remove('is-closing', 'is-entering');
  readerSheet.removeAttribute('style');
}

function showIndexView(restoreScroll = false, onReady = null) {
  const token = ++viewTransitionId;
  document.title = BLOG_TITLE;

  const prefersReducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const shouldAnimateClose = !readerView.hidden && !prefersReducedMotion;

  if (shouldAnimateClose) {
    const rect = readerSheet.getBoundingClientRect();
    readerSheet.classList.remove('is-entering');
    readerView.classList.add('is-overlay');
    Object.assign(readerSheet.style, {
      position: 'fixed',
      top: `${rect.top}px`,
      left: `${rect.left}px`,
      width: `${rect.width}px`,
      margin: '0',
      zIndex: '20',
    });
    readerSheet.classList.add('is-closing');
  } else {
    clearClosingOverlay();
    readerView.hidden = true;
  }

  setAmbientCover(null);
  setActiveUnlistedLink(null);
  document.body.classList.remove('is-reading');
  indexView.hidden = false;
  indexView.classList.remove('is-revealing');
  if (shouldAnimateClose) {
    void indexView.offsetWidth;
    indexView.classList.add('is-revealing');
  }
  window.scrollTo({ top: restoreScroll ? savedIndexScrollY : 0, behavior: 'instant' });
  syncScrollTopBar();
  if (onReady) onReady();

  if (shouldAnimateClose) {
    let finished = false;
    const finish = () => {
      if (finished) return;
      finished = true;
      if (token !== viewTransitionId) return;
      clearClosingOverlay();
      readerView.hidden = true;
    };
    readerSheet.addEventListener('animationend', finish, { once: true });
    setTimeout(finish, 540);
  }
}

function findUnlistedByTitle(title) {
  const target = normalizeText(title.trim());
  return unlistedPages.find(p => normalizeText(p.title.trim()) === target) || null;
}

function setActiveUnlistedLink(activeTitle = null) {
  const target = activeTitle ? normalizeText(activeTitle.trim()) : null;
  document.querySelectorAll('[data-unlisted-title]').forEach(btn => {
    const isActive = Boolean(target) && normalizeText(btn.dataset.unlistedTitle.trim()) === target;
    btn.classList.toggle('is-active', isActive);
    btn.setAttribute('aria-current', isActive ? 'page' : 'false');
  });
}

function wireUnlistedLinks() {
  document.querySelectorAll('[data-unlisted-title]').forEach(btn => {
    const page = findUnlistedByTitle(btn.dataset.unlistedTitle);
    btn.disabled = !page;
    btn.onclick = page
      ? () => (btn.classList.contains('is-active') ? navigateToIndex(true) : navigateToPost(page.slug))
      : null;
  });
}

function showPostView(slug) {
  ++viewTransitionId;
  clearClosingOverlay();
  const postIndex = allPosts.findIndex(p => p.slug === slug);
  const isUnlisted = postIndex === -1;
  const post = isUnlisted
    ? unlistedPages.find(p => p.slug === slug)
    : allPosts[postIndex];
  if (!post) {
    readerView.hidden = true;
    showIndexView(false);
    return;
  }

  indexView.hidden = true;
  readerView.hidden = false;
  document.body.classList.add('is-reading');
  void readerSheet.offsetWidth;
  readerSheet.classList.add('is-entering');
  readerSheet.addEventListener(
    'animationend',
    () => readerSheet.classList.remove('is-entering'),
    { once: true }
  );
  document.title = `${post.title} · ${BLOG_TITLE}`;
  setAmbientCover(post.cover);
  setActiveUnlistedLink(isUnlisted ? post.title : null);

  // Header metadata & clickable tema tags
  const longDate = formatSpanishDate(post.fecha, true);
  const readTime = `${post.reading_time_min} min`;
  const topTipoEl = document.getElementById('readerTopTipo');
  const metaEl = document.getElementById('readerMeta');
  const temasEl = document.getElementById('readerTemas');
  topTipoEl.hidden = isUnlisted;
  topTipoEl.textContent = isUnlisted ? '' : (post.tipo || '');
  document.getElementById('readerTitle').textContent = post.title;
  if (readerScrollTitle) readerScrollTitle.textContent = post.title;
  metaEl.hidden = isUnlisted;
  metaEl.textContent = isUnlisted ? '' : [longDate, readTime].filter(Boolean).join(' · ');
  temasEl.hidden = isUnlisted;

  // Previous / next post navigation
  const prevPost = !isUnlisted && postIndex > 0 ? allPosts[postIndex - 1] : null;
  const nextPost = !isUnlisted && postIndex < allPosts.length - 1 ? allPosts[postIndex + 1] : null;
  setReaderNavBtn(document.getElementById('prevPostBtn'), prevPost, 'Anterior');
  setReaderNavBtn(document.getElementById('nextPostBtn'), nextPost, 'Siguiente');

  temasEl.replaceChildren(
    ...(isUnlisted ? [] : (post.temas || [])).map(tema => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'tema-tag';
      btn.textContent = `#${tema}`;
      btn.addEventListener('click', () => {
        activeTipos.clear();
        activeTemas.clear();
        activeTemas.add(tema);
        activeSearchQuery = '';
        if (searchInput) searchInput.value = '';
        resetDateFilter();
        updateCollection();
        navigateToIndex(false, () => {
          document.getElementById('collectionSection').scrollIntoView({ behavior: 'smooth' });
        });
      });
      return btn;
    })
  );

  // Cover image & attribution
  const coverFig = document.getElementById('readerCoverFigure');
  const coverImg = document.getElementById('readerCoverImg');
  const coverCap = document.getElementById('readerCoverCaption');
  if (post.cover) {
    coverFig.hidden = false;
    coverImg.src = post.cover;
    coverImg.alt = post.title;
    coverCap.hidden = !post.imagen_html;
    coverCap.innerHTML = post.imagen_html || '';
  } else {
    coverFig.hidden = true;
    coverImg.removeAttribute('src');
  }

  // Article body & internal post links
  const prose = document.getElementById('readerProse');
  prose.innerHTML = post.content_html || '';
  prose.querySelectorAll('a[data-post-slug]').forEach(anchor => {
    anchor.addEventListener('click', (e) => {
      if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      e.preventDefault();
      navigateToPost(anchor.dataset.postSlug);
    });
  });

  window.scrollTo({ top: 0, behavior: 'instant' });
  syncScrollTopBar();
}

function setReaderNavBtn(btn, targetPost, label) {
  btn.classList.toggle('is-disabled', !targetPost);
  btn.disabled = !targetPost;
  btn.dataset.postSlug = targetPost ? targetPost.slug : '';
  btn.title = targetPost ? targetPost.title : '';
  btn.setAttribute('aria-label', targetPost ? `${label}: ${targetPost.title}` : label);
}

// -- URL navigation & events --

function navigateToPost(slug) {
  if (!indexView.hidden) {
    savedIndexScrollY = window.scrollY;
  }
  const url = new URL(window.location.href);
  url.searchParams.set('post', slug);
  history.pushState({ post: slug }, '', url);
  showPostView(slug);
}

function navigateToIndex(restoreScroll = true, onReady = null) {
  if (readerSheet.classList.contains('is-closing')) return;
  const url = new URL(window.location.href);
  url.searchParams.delete('post');
  history.pushState({}, '', url);
  showIndexView(restoreScroll, onReady);
}

document.getElementById('backToBlogBottom').addEventListener('click', () => navigateToIndex(true));
document.getElementById('prevPostBtn').addEventListener('click', (e) => {
  const slug = e.currentTarget.dataset.postSlug;
  if (slug) navigateToPost(slug);
});
document.getElementById('nextPostBtn').addEventListener('click', (e) => {
  const slug = e.currentTarget.dataset.postSlug;
  if (slug) navigateToPost(slug);
});
document.getElementById('filterResetBtn').addEventListener('click', () => {
  activeTipos.clear();
  activeTemas.clear();
  activeSearchQuery = '';
  if (searchInput) searchInput.value = '';
  resetDateFilter();
  updateCollection();
});

searchInput?.addEventListener('input', () => {
  activeSearchQuery = searchInput.value;
  updateCollection();
});

searchClearBtn?.addEventListener('click', () => {
  activeSearchQuery = '';
  searchInput.value = '';
  searchInput.focus();
  updateCollection();
});

sortToggleBtn?.addEventListener('click', () => {
  const isOpen = sortDrawer.classList.toggle('is-open');
  sortToggleBtn.setAttribute('aria-expanded', String(isOpen));
});

filtersToggleBtn?.addEventListener('click', () => {
  const isOpen = filtersDrawer.classList.toggle('is-open');
  filtersToggleBtn.setAttribute('aria-expanded', String(isOpen));
});

// Floating scroll top bars (indexView bar & readerView pill bar)
function syncScrollTopBar() {
  if (scrollTopBar) {
    if (indexView.hidden) {
      scrollTopBar.classList.remove('is-visible');
    } else {
      const titleEl = document.querySelector('.masthead h1');
      const titleOutOfView = titleEl ? titleEl.getBoundingClientRect().bottom <= 0 : window.scrollY > 160;
      scrollTopBar.classList.toggle('is-visible', titleOutOfView);
    }
  }

  if (readerScrollBar || readerScrollTopBtn) {
    let showReaderFloating = false;
    if (!readerView.hidden && !readerSheet.classList.contains('is-closing')) {
      const readerTitleEl = document.getElementById('readerTitle');
      showReaderFloating = readerTitleEl
        ? readerTitleEl.getBoundingClientRect().bottom <= 0
        : window.scrollY > 120;
    }
    readerScrollBar?.classList.toggle('is-visible', showReaderFloating);
    readerScrollTopBtn?.classList.toggle('is-visible', showReaderFloating);
  }
}

function scrollToTop() {
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

window.addEventListener(
  'scroll',
  () => {
    if (!scrollTicking) {
      window.requestAnimationFrame(() => {
        syncScrollTopBar();
        scrollTicking = false;
      });
      scrollTicking = true;
    }
  },
  { passive: true }
);

scrollTopBtn?.addEventListener('click', scrollToTop);
readerScrollBtn?.addEventListener('click', scrollToTop);
readerScrollTopBtn?.addEventListener('click', scrollToTop);

// Background click & Escape key dismissal
function isOutsidePostSheet(target) {
  return !(target instanceof Element) || !target.closest('.reader-sheet, .top-nav, .reader-scroll-bar, .reader-scroll-top-btn');
}

document.addEventListener('pointerdown', (e) => {
  pointerDownOutsideSheet =
    !readerView.hidden && e.button === 0 && isOutsidePostSheet(e.target);
});

document.addEventListener('click', (e) => {
  if (!pointerDownOutsideSheet || readerView.hidden) return;
  pointerDownOutsideSheet = false;
  if (!isOutsidePostSheet(e.target)) return;
  if (window.getSelection()?.toString()) return;
  navigateToIndex(true);
});

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !readerView.hidden) {
    navigateToIndex(true);
  }
});

window.addEventListener('popstate', () => {
  const slug = new URLSearchParams(window.location.search).get('post');
  if (slug) {
    showPostView(slug);
  } else {
    showIndexView(true);
  }
});

// -- Initialization --

function renderDescription(descriptionHtml) {
  const container = document.getElementById('blogDescription');
  if (!container || !descriptionHtml) return;

  const sections = descriptionHtml.split(/(?:<br\s*\/?>\s*){2,}/i).map(s => s.trim()).filter(Boolean);
  let taglineHtml = '';
  let contentHtml = descriptionHtml;

  if (sections.length >= 2) {
    taglineHtml = `<p class="masthead-tagline">${sections[0]}</p>`;
    contentHtml = sections.slice(1).join('<br><br>');
  }

  const brMatch = contentHtml.match(/<br\s*\/?>/i);
  let bodyHtml = '';
  if (brMatch) {
    const firstLine = contentHtml.slice(0, brMatch.index).trim();
    const rest = contentHtml.slice(brMatch.index + brMatch[0].length).trim();
    const greeting = firstLine ? `<p class="masthead-greeting">${firstLine}</p>` : '';
    const body = rest ? `<p>${rest}</p>` : '';
    bodyHtml = greeting + body;
  } else {
    bodyHtml = `<p>${contentHtml}</p>`;
  }

  container.className = taglineHtml ? '' : 'masthead-subtitle';
  container.innerHTML = taglineHtml
    ? `${taglineHtml}<div class="masthead-subtitle">${bodyHtml}</div>`
    : bodyHtml;
  container.hidden = false;
}

async function initBlog() {
  try {
    const res = await fetch('posts.json');
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    allPosts = (data.posts || []).map(indexPostForSearch);
    unlistedPages = data.unlisted || [];
    wireUnlistedLinks();
    renderDescription(data.description_html);
    renderHighlights();
    updateCollection();

    const initialSlug = new URLSearchParams(window.location.search).get('post');
    if (initialSlug) {
      showPostView(initialSlug);
    }
  } catch (err) {
    console.error('Error cargando los textos:', err);
    const empty = document.getElementById('emptyState');
    empty.hidden = false;
    empty.textContent = 'No se pudieron cargar los textos en este momento.';
  }
}

initBlog();
