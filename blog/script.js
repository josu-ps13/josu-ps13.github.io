const BLOG_TITLE = 'Baúl de Demóstenes';
const MONTHS_ES_SHORT = [
  'ene', 'feb', 'mar', 'abr', 'may', 'jun',
  'jul', 'ago', 'sep', 'oct', 'nov', 'dic',
];

let allPosts = [];
let activeTipo = null;
let activeTema = null;
let savedIndexScrollY = 0;

const ambientCover = document.getElementById('ambientCover');
const ambientCoverImg = document.getElementById('ambientCoverImg');
const indexView = document.getElementById('indexView');
const readerView = document.getElementById('readerView');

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

function setAmbientCover(coverUrl) {
  if (coverUrl) {
    ambientCoverImg.style.backgroundImage = `url("${encodeURI(coverUrl)}")`;
    ambientCover.classList.add('is-active');
    document.body.classList.add('has-ambient-cover');
  } else {
    ambientCover.classList.remove('is-active');
    document.body.classList.remove('has-ambient-cover');
  }
}

function buildCoverMarkup(post) {
  if (post.cover) {
    return `<img src="${escapeHtml(post.cover)}" alt="${escapeHtml(post.title)}" loading="lazy" />`;
  }
  return `
    <div class="cover-placeholder" aria-hidden="true">
      <span class="cover-placeholder-glyph">✦</span>
      <span class="cover-placeholder-type">${escapeHtml(post.tipo || 'Texto')}</span>
    </div>
  `;
}

function createCardElement(post, isHighlight = false) {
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
      <p class="card-excerpt">${escapeHtml(post.excerpt || '')}</p>
    </div>
  `;
  return link;
}

function renderFilters() {
  const tipos = Array.from(new Set(allPosts.map(p => p.tipo).filter(Boolean)));
  const temasSet = new Set();
  allPosts.forEach(p => (p.temas || []).forEach(t => temasSet.add(t)));
  const temas = Array.from(temasSet).sort((a, b) => a.localeCompare(b, 'es'));

  const tipoContainer = document.getElementById('tipoFilters');
  const temaContainer = document.getElementById('temaFilters');

  tipoContainer.replaceChildren(
    makeFilterPill('Todos', activeTipo === null, () => {
      activeTipo = null;
      updateCollection();
    }),
    ...tipos.map(tipo =>
      makeFilterPill(tipo, activeTipo === tipo, () => {
        activeTipo = activeTipo === tipo ? null : tipo;
        updateCollection();
      })
    )
  );

  temaContainer.replaceChildren(
    makeFilterPill('Todos', activeTema === null, () => {
      activeTema = null;
      updateCollection();
    }),
    ...temas.map(tema =>
      makeFilterPill(tema, activeTema === tema, () => {
        activeTema = activeTema === tema ? null : tema;
        updateCollection();
      })
    )
  );

  document.getElementById('filterResetRow').hidden = !(activeTipo || activeTema);
}

function makeFilterPill(label, isActive, onClick) {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'filter-pill' + (isActive ? ' active' : '');
  btn.textContent = label;
  btn.addEventListener('click', onClick);
  return btn;
}

function renderHighlights() {
  const pinned = allPosts.filter(p => p.pinned);
  const section = document.getElementById('highlightsSection');
  const grid = document.getElementById('highlightsGrid');
  if (!pinned.length) {
    section.hidden = true;
    return;
  }
  section.hidden = false;
  grid.replaceChildren(...pinned.map(p => createCardElement(p, true)));
}

function updateCollection() {
  renderFilters();
  const hasActiveFilter = Boolean(activeTipo || activeTema);

  // Unfiltered: show remaining (non-pinned) entries so pinned entries aren't duplicated.
  // Filtered: search across all posts (including pinned) so no matching post is hidden.
  const pool = hasActiveFilter ? allPosts : allPosts.filter(p => !p.pinned);
  const filtered = pool.filter(post => {
    if (activeTipo && post.tipo !== activeTipo) return false;
    if (activeTema && !(post.temas || []).includes(activeTema)) return false;
    return true;
  });

  document.getElementById('collectionTitle').textContent = hasActiveFilter
    ? 'Resultados filtrados'
    : 'Todos los textos';
  document.getElementById('collectionCount').textContent =
    `${filtered.length} ${filtered.length === 1 ? 'texto' : 'textos'}`;

  const grid = document.getElementById('postsGrid');
  const empty = document.getElementById('emptyState');
  grid.replaceChildren(...filtered.map(p => createCardElement(p, false)));
  empty.hidden = filtered.length > 0;
}

function showIndexView(restoreScroll = false) {
  readerView.hidden = true;
  indexView.hidden = false;
  document.title = BLOG_TITLE;
  setAmbientCover(null);
  window.scrollTo({ top: restoreScroll ? savedIndexScrollY : 0, behavior: 'auto' });
}

function showPostView(slug) {
  const post = allPosts.find(p => p.slug === slug);
  if (!post) {
    showIndexView(false);
    return;
  }

  indexView.hidden = true;
  readerView.hidden = false;
  document.title = `${post.title} · ${BLOG_TITLE}`;
  setAmbientCover(post.cover);

  document.getElementById('readerTopTipo').textContent = post.tipo || '';
  document.getElementById('readerTitle').textContent = post.title;

  const longDate = formatSpanishDate(post.fecha, true);
  const readTime = `${post.reading_time_min} min`;
  document.getElementById('readerMeta').textContent = [longDate, readTime].filter(Boolean).join(' · ');
  document.getElementById('readerFooterDate').textContent = longDate;

  // Tema tags (clickable to filter on index)
  const temasEl = document.getElementById('readerTemas');
  temasEl.replaceChildren(
    ...(post.temas || []).map(tema => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'tema-tag';
      btn.textContent = `#${tema}`;
      btn.addEventListener('click', () => {
        activeTipo = null;
        activeTema = tema;
        updateCollection();
        navigateToIndex(false);
        document.getElementById('collectionSection').scrollIntoView({ behavior: 'smooth' });
      });
      return btn;
    })
  );

  // Cover image & credit
  const coverFig = document.getElementById('readerCoverFigure');
  const coverImg = document.getElementById('readerCoverImg');
  const coverCap = document.getElementById('readerCoverCaption');
  if (post.cover) {
    coverFig.hidden = false;
    coverImg.src = post.cover;
    coverImg.alt = post.title;
    if (post.imagen_html) {
      coverCap.hidden = false;
      coverCap.innerHTML = post.imagen_html;
    } else {
      coverCap.hidden = true;
      coverCap.innerHTML = '';
    }
  } else {
    coverFig.hidden = true;
    coverImg.removeAttribute('src');
  }

  // Article body + internal cross-post link interception
  const prose = document.getElementById('readerProse');
  prose.innerHTML = post.content_html || '';
  prose.querySelectorAll('a[data-post-slug]').forEach(anchor => {
    anchor.addEventListener('click', (e) => {
      if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      e.preventDefault();
      navigateToPost(anchor.dataset.postSlug);
    });
  });

  window.scrollTo({ top: 0, behavior: 'auto' });
}

function navigateToPost(slug) {
  if (!indexView.hidden) {
    savedIndexScrollY = window.scrollY;
  }
  const url = new URL(window.location.href);
  url.searchParams.set('post', slug);
  history.pushState({ post: slug }, '', url);
  showPostView(slug);
}

function navigateToIndex(restoreScroll = true) {
  const url = new URL(window.location.href);
  url.searchParams.delete('post');
  history.pushState({}, '', url);
  showIndexView(restoreScroll);
}

document.getElementById('backToBlogTop').addEventListener('click', () => navigateToIndex(true));
document.getElementById('backToBlogBottom').addEventListener('click', () => navigateToIndex(true));
document.getElementById('filterResetBtn').addEventListener('click', () => {
  activeTipo = null;
  activeTema = null;
  updateCollection();
});

window.addEventListener('popstate', () => {
  const slug = new URLSearchParams(window.location.search).get('post');
  if (slug) {
    showPostView(slug);
  } else {
    showIndexView(true);
  }
});

async function initBlog() {
  try {
    const res = await fetch('data/posts.json');
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    allPosts = data.posts || [];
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
