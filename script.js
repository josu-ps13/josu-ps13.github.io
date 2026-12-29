function showPage(target) {
  document.querySelectorAll('.page').forEach(p => p.classList.remove('active'));
  document.getElementById('page-' + target).classList.add('active');
  document.querySelectorAll('.tab-btn').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.target === target);
  });
  window.scrollTo({ top: 0, behavior: 'auto' });
  localStorage.setItem('activePage', target);
}

document.querySelectorAll('[data-target]').forEach(el => {
  el.addEventListener('click', () => showPage(el.dataset.target));
});

const savedPage = localStorage.getItem('activePage');
if (savedPage && document.getElementById('page-' + savedPage)) {
  showPage(savedPage);
}

const tabBar = document.getElementById('tabBar');
const scrollTabBar = document.getElementById('scrollTabBar');
const floatingContents = document.getElementById('floatingContents');
const floatingContentsTrigger = document.getElementById('floatingContentsTrigger');
const entriesDialog = document.getElementById('entriesDialog');
const entriesDialogTitle = document.getElementById('entriesDialogTitle');
const entriesDialogContent = document.getElementById('entriesDialogContent');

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
    entriesDialogTitle.textContent = section.querySelector('h2').textContent;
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

function closeExperienceContents() {
  floatingContents.classList.remove('is-open');
  floatingContentsTrigger.setAttribute('aria-expanded', 'false');
}

function syncExperienceContents() {
  const tabBarBottom = tabBar.offsetTop + tabBar.offsetHeight;
  const activePage = document.querySelector('.page.active');
  let hasLinks = false;
  document.querySelectorAll('.floating-contents-link').forEach(link => {
    const onActivePage = activePage.contains(document.getElementById(link.dataset.section));
    link.hidden = !onActivePage;
    hasLinks ||= onActivePage;
  });
  const isVisible = hasLinks && window.scrollY > tabBarBottom;
  floatingContents.classList.toggle('is-visible', isVisible);
  if (!isVisible) closeExperienceContents();
}

function syncScrollTabBar() {
  const tabBarBottom = tabBar.offsetTop + tabBar.offsetHeight;
  scrollTabBar.classList.toggle('is-visible', window.scrollY > tabBarBottom);
  syncExperienceContents();
}

window.addEventListener('scroll', syncScrollTabBar, { passive: true });
syncScrollTabBar();

floatingContentsTrigger.addEventListener('click', () => {
  const isOpen = floatingContents.classList.toggle('is-open');
  floatingContentsTrigger.setAttribute('aria-expanded', String(isOpen));
});

document.querySelectorAll('.floating-contents-link').forEach(link => {
  link.addEventListener('click', () => {
    document.getElementById(link.dataset.section).scrollIntoView({ behavior: 'smooth', block: 'start' });
    closeExperienceContents();
  });
});

document.addEventListener('click', event => {
  if (!floatingContents.contains(event.target)) closeExperienceContents();
});

document.addEventListener('keydown', event => {
  if (event.key === 'Escape') {
    closeExperienceContents();
    if (entriesDialog.open) entriesDialog.close();
  }
});

// ── Carousel ──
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

  // Build one caption item per slide so it can slide in sync with the images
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

  // Build navigation dots dynamically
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

  previousButton?.addEventListener('click', () => goToSlide(currentIndex - 1));
  nextButton?.addEventListener('click', () => goToSlide(currentIndex + 1));

  function startTimer() {
    stopTimer();
    timer = setInterval(() => {
      goToSlide(currentIndex + 1);
    }, 3500);
  }

  function stopTimer() {
    if (timer) clearInterval(timer);
  }

  carousel.addEventListener('mouseenter', stopTimer);
  carousel.addEventListener('mouseleave', startTimer);

  startTimer();
}

initCarousel();

const favicon = document.getElementById('site-favicon');
function syncFavicon() {
  const theme = document.documentElement.dataset.theme || 'light';
  favicon.href = theme === 'dark' ? 'assets/favicon-dark.svg' : 'assets/favicon.svg';
}

const observer = new MutationObserver((mutations) => {
  mutations.forEach((mutation) => {
    if (mutation.attributeName === 'data-theme') syncFavicon();
  });
});

observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
syncFavicon();
