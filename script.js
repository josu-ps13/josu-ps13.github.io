// -- DOM references --

const tabBar = document.getElementById('tabBar');
const scrollTabBar = document.getElementById('scrollTabBar');
const floatingOutline = document.getElementById('floatingOutline');
const outlineRail = document.getElementById('outlineRail');
const floatingOutlineMenu = document.getElementById('floatingOutlineMenu');
const floatingOutlineTrigger = document.getElementById('floatingOutlineTrigger');
const entriesDialog = document.getElementById('entriesDialog');
const entriesDialogTitle = document.getElementById('entriesDialogTitle');
const entriesDialogContent = document.getElementById('entriesDialogContent');
const favicon = document.getElementById('site-favicon');

let currentOutlineSections = [];
let scrollTicking = false;

// -- Floating section outline --

function closeOutlineMenu() {
  floatingOutline.classList.remove('is-open');
  floatingOutlineTrigger.setAttribute('aria-expanded', 'false');
}

function updateActiveOutlineSection() {
  if (!currentOutlineSections.length) return;

  const atBottom =
    window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 8;
  let activeIdx = 0;

  if (atBottom) {
    activeIdx = currentOutlineSections.length - 1;
  } else {
    const probeY = window.scrollY + window.innerHeight * 0.28;
    currentOutlineSections.forEach((sec, idx) => {
      const top = sec.getBoundingClientRect().top + window.scrollY;
      if (top <= probeY) activeIdx = idx;
    });
  }

  outlineRail.querySelectorAll('.outline-tick').forEach((tick, idx) => {
    tick.classList.toggle('is-active', idx === activeIdx);
  });
  floatingOutlineMenu.querySelectorAll('.floating-outline-link').forEach((btn, idx) => {
    btn.classList.toggle('is-active', idx === activeIdx);
  });
}

function buildPageOutline() {
  closeOutlineMenu();
  const activePage = document.querySelector('.page.active');
  const sections = activePage
    ? Array.from(activePage.querySelectorAll(':scope > section')).filter(s => s.querySelector('h2'))
    : [];

  currentOutlineSections = sections.length >= 2 ? sections : [];

  if (!currentOutlineSections.length) {
    floatingOutline.classList.remove('is-visible');
    outlineRail.replaceChildren();
    floatingOutlineMenu.replaceChildren();
    return;
  }

  const ticks = currentOutlineSections.map(() => {
    const tick = document.createElement('span');
    tick.className = 'outline-tick';
    return tick;
  });

  const links = currentOutlineSections.map(sec => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'floating-outline-link';
    btn.setAttribute('role', 'menuitem');
    btn.textContent = sec.querySelector('h2').textContent.trim();
    btn.addEventListener('click', () => {
      sec.scrollIntoView({ behavior: 'smooth', block: 'start' });
      btn.blur();
      closeOutlineMenu();
    });
    return btn;
  });

  outlineRail.replaceChildren(...ticks);
  floatingOutlineMenu.replaceChildren(...links);
  floatingOutline.classList.add('is-visible');
  updateActiveOutlineSection();
}

floatingOutlineTrigger.addEventListener('click', () => {
  const isOpen = floatingOutline.classList.toggle('is-open');
  floatingOutlineTrigger.setAttribute('aria-expanded', String(isOpen));
});

document.addEventListener('click', event => {
  if (!floatingOutline.contains(event.target)) closeOutlineMenu();
});

// -- Page tab navigation --

function syncScrollTabBar() {
  const tabBarBottom = tabBar.offsetTop + tabBar.offsetHeight;
  scrollTabBar.classList.toggle('is-visible', window.scrollY > tabBarBottom);
  updateActiveOutlineSection();
}

function showPage(target) {
  document.querySelectorAll('.page').forEach(p => p.classList.remove('active'));
  document.getElementById('page-' + target).classList.add('active');
  document.querySelectorAll('.tab-btn').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.target === target);
  });
  window.scrollTo({ top: 0, behavior: 'auto' });
  localStorage.setItem('activePage', target);
  buildPageOutline();
  syncScrollTabBar();
}

document.querySelectorAll('[data-target]').forEach(el => {
  el.addEventListener('click', () => showPage(el.dataset.target));
});

window.addEventListener(
  'scroll',
  () => {
    if (!scrollTicking) {
      window.requestAnimationFrame(() => {
        syncScrollTabBar();
        scrollTicking = false;
      });
      scrollTicking = true;
    }
  },
  { passive: true }
);

const savedPage = localStorage.getItem('activePage');
if (savedPage && document.getElementById('page-' + savedPage)) {
  showPage(savedPage);
} else {
  buildPageOutline();
  syncScrollTabBar();
}

// -- "See more" entries dialog --

document.querySelectorAll('.entry-list').forEach(entryList => {
  const entries = entryList.querySelectorAll(':scope > .cv-entry');
  if (entries.length <= 3) return;

  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'see-more-button';
  button.textContent = 'See more';
  entryList.appendChild(button);

  button.addEventListener('click', () => {
    const section = entryList.closest('section');
    entriesDialogTitle.innerHTML = section.querySelector('h2').innerHTML;
    entriesDialogContent.replaceChildren(...Array.from(entries, entry => entry.cloneNode(true)));
    entriesDialog.showModal();
    document.documentElement.classList.add('dialog-open');
  });
});

entriesDialog.addEventListener('close', () => document.documentElement.classList.remove('dialog-open'));
document.getElementById('entriesDialogClose').addEventListener('click', () => entriesDialog.close());
entriesDialog.addEventListener('click', event => {
  if (event.target === entriesDialog) entriesDialog.close();
});

document.addEventListener('keydown', event => {
  if (event.key === 'Escape') {
    closeOutlineMenu();
    if (entriesDialog.open) entriesDialog.close();
  }
});

// -- Photo carousel --

async function initCarousel() {
  const carousel = document.getElementById('aboutmeCarousel');
  if (!carousel) return;

  const track = carousel.querySelector('.carousel-track');

  try {
    const res = await fetch('assets/images/carousel.txt');
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const lines = (await res.text()).split(/\r?\n/);

    track.innerHTML = '';
    lines.forEach(rawLine => {
      const line = rawLine.trim();
      if (!line || line.startsWith('#')) return;

      const sepIdx = line.indexOf('|');
      const filename = (sepIdx === -1 ? line : line.slice(0, sepIdx)).trim();
      const caption = (sepIdx === -1 ? '' : line.slice(sepIdx + 1)).trim();
      if (!filename) return;

      const img = document.createElement('img');
      img.className = 'carousel-slide';
      img.src = `assets/images/${filename}`;
      img.alt = caption;
      img.dataset.caption = caption;
      track.appendChild(img);
    });
  } catch (err) {
    console.error('Failed to load carousel.txt:', err);
    return;
  }

  const slides = carousel.querySelectorAll('.carousel-slide');
  const dotsContainer = carousel.querySelector('.carousel-dots');
  const captionTrack = document.getElementById('aboutmeCarouselCaption');
  const previousButton = carousel.querySelector('.carousel-arrow-prev');
  const nextButton = carousel.querySelector('.carousel-arrow-next');
  if (!slides.length) return;

  // Build synchronized slide captions
  if (captionTrack) {
    captionTrack.innerHTML = '';
    slides.forEach(slide => {
      const item = document.createElement('p');
      item.className = 'carousel-caption';
      item.textContent = slide.dataset.caption || '';
      captionTrack.appendChild(item);
    });
  }

  let currentIndex = 0;
  let timer = null;
  slides[0]?.classList.add('active');

  // Build navigation dots
  dotsContainer.innerHTML = '';
  slides.forEach((_, i) => {
    const dot = document.createElement('div');
    dot.className = 'carousel-dot' + (i === 0 ? ' active' : '');
    dot.addEventListener('click', () => goToSlide(i));
    dotsContainer.appendChild(dot);
  });

  const dots = dotsContainer.querySelectorAll('.carousel-dot');

  function goToSlide(index) {
    dots[currentIndex]?.classList.remove('active');
    slides[currentIndex]?.classList.remove('active');

    currentIndex = (index + slides.length) % slides.length;

    const offset = `-${currentIndex * 100}%`;
    track.style.transform = `translateX(${offset})`;
    if (captionTrack) captionTrack.style.transform = `translateX(${offset})`;
    dots[currentIndex]?.classList.add('active');
    slides[currentIndex]?.classList.add('active');
  }

  function startTimer() {
    stopTimer();
    timer = setInterval(() => goToSlide(currentIndex + 1), 3500);
  }

  function stopTimer() {
    if (timer) clearInterval(timer);
  }

  previousButton?.addEventListener('click', () => goToSlide(currentIndex - 1));
  nextButton?.addEventListener('click', () => goToSlide(currentIndex + 1));
  carousel.addEventListener('mouseenter', stopTimer);
  carousel.addEventListener('mouseleave', startTimer);

  startTimer();
}

initCarousel();

// -- Theme favicon sync --

function syncFavicon() {
  const theme = document.documentElement.dataset.theme || 'light';
  favicon.href = theme === 'dark' ? 'assets/favicon-dark.svg' : 'assets/favicon.svg';
}

new MutationObserver(mutations => {
  if (mutations.some(m => m.attributeName === 'data-theme')) syncFavicon();
}).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });

syncFavicon();
