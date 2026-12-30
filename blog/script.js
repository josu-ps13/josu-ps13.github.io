// -- Constants & state --

const BLOG_TITLE = 'Baúl de Demóstenes';
const MONTHS_ES_SHORT = [
  'ene', 'feb', 'mar', 'abr', 'may', 'jun',
  'jul', 'ago', 'sep', 'oct', 'nov', 'dic',
];

let allPosts = [];
let activeTipo = null;
let activeTema = null;
let savedIndexScrollY = 0;
let viewTransitionId = 0;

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

// -- Post cards & filters --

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

function makeFilterPill(label, isActive, onClick) {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'filter-pill' + (isActive ? ' active' : '');
  btn.textContent = label;
  btn.addEventListener('click', onClick);
  return btn;
}

function renderFilters() {
  const tipos = Array.from(new Set(allPosts.map(p => p.tipo).filter(Boolean)));
  const temas = Array.from(new Set(allPosts.flatMap(p => p.temas || [])))
    .sort((a, b) => a.localeCompare(b, 'es'));

  document.getElementById('tipoFilters').replaceChildren(
    makeFilterPill('todos', activeTipo === null, () => {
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

  document.getElementById('temaFilters').replaceChildren(
    makeFilterPill('todos', activeTema === null, () => {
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
  renderFilters();
  const hasActiveFilter = Boolean(activeTipo || activeTema);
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

  document.getElementById('postsGrid').replaceChildren(
    ...filtered.map(p => createCardElement(p, false))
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

function showPostView(slug) {
  ++viewTransitionId;
  clearClosingOverlay();
  const post = allPosts.find(p => p.slug === slug);
  if (!post) {
    readerView.hidden = true;
    showIndexView(false);
    return;
  }

  indexView.hidden = true;
  readerView.hidden = false;
  void readerSheet.offsetWidth;
  readerSheet.classList.add('is-entering');
  readerSheet.addEventListener(
    'animationend',
    () => readerSheet.classList.remove('is-entering'),
    { once: true }
  );
  document.title = `${post.title} · ${BLOG_TITLE}`;
  setAmbientCover(post.cover);

  // Header metadata & clickable tema tags
  const longDate = formatSpanishDate(post.fecha, true);
  const readTime = `${post.reading_time_min} min`;
  document.getElementById('readerTopTipo').textContent = post.tipo || '';
  document.getElementById('readerTitle').textContent = post.title;
  if (readerScrollTitle) readerScrollTitle.textContent = post.title;
  document.getElementById('readerMeta').textContent = [longDate, readTime].filter(Boolean).join(' · ');

  // Previous / next post navigation
  const postIndex = allPosts.findIndex(p => p.slug === slug);
  const prevPost = postIndex > 0 ? allPosts[postIndex - 1] : null;
  const nextPost = postIndex >= 0 && postIndex < allPosts.length - 1 ? allPosts[postIndex + 1] : null;
  const prevBtn = document.getElementById('prevPostBtn');
  const nextBtn = document.getElementById('nextPostBtn');

  prevBtn.classList.toggle('is-disabled', !prevPost);
  prevBtn.disabled = !prevPost;
  prevBtn.dataset.postSlug = prevPost ? prevPost.slug : '';
  prevBtn.title = prevPost ? prevPost.title : '';
  prevBtn.setAttribute('aria-label', prevPost ? `Anterior: ${prevPost.title}` : 'Anterior');

  nextBtn.classList.toggle('is-disabled', !nextPost);
  nextBtn.disabled = !nextPost;
  nextBtn.dataset.postSlug = nextPost ? nextPost.slug : '';
  nextBtn.title = nextPost ? nextPost.title : '';
  nextBtn.setAttribute('aria-label', nextPost ? `Siguiente: ${nextPost.title}` : 'Siguiente');

  document.getElementById('readerTemas').replaceChildren(
    ...(post.temas || []).map(tema => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'tema-tag';
      btn.textContent = `#${tema}`;
      btn.addEventListener('click', () => {
        activeTipo = null;
        activeTema = tema;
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

document.getElementById('backToBlogTop').addEventListener('click', () => navigateToIndex(true));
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
  activeTipo = null;
  activeTema = null;
  updateCollection();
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
    const showReaderFloating =
      !readerView.hidden &&
      !readerSheet.classList.contains('is-closing') &&
      (() => {
        const readerTitleEl = document.getElementById('readerTitle');
        return readerTitleEl
          ? readerTitleEl.getBoundingClientRect().bottom <= 0
          : window.scrollY > 120;
      })();
    readerScrollBar?.classList.toggle('is-visible', showReaderFloating);
    readerScrollTopBtn?.classList.toggle('is-visible', showReaderFloating);
  }
}

let scrollTicking = false;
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

scrollTopBtn?.addEventListener('click', () => {
  window.scrollTo({ top: 0, behavior: 'smooth' });
});

readerScrollBtn?.addEventListener('click', () => {
  window.scrollTo({ top: 0, behavior: 'smooth' });
});

readerScrollTopBtn?.addEventListener('click', () => {
  window.scrollTo({ top: 0, behavior: 'smooth' });
});

// Background click & Escape key dismissal
let pointerDownOutsideSheet = false;

function isOutsidePostSheet(target) {
  return !(target instanceof Element) || !target.closest('.reader-sheet, .top-nav, .reader-scroll-bar, .reader-scroll-top-btn, .blog-footer p');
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
    allPosts = data.posts || [];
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
