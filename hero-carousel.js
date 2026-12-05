const heroCarouselImagePool = [
  '/assets/covers/Tal Doluth cover.webp',
  '/assets/covers/Order of Tavern Sample cover.webp',
  '/assets/covers/Merchant book cover new.webp',
  '/assets/covers/Into the Dwarf Fortress Book Cover.webp',
  '/assets/covers/dbb517_250-3-3-.webp',
  '/assets/covers/criminal cover.webp',
  '/assets/covers/cover2536.webp',
  '/assets/covers/cover.webp',
  '/assets/covers/cover-3.webp',
  '/assets/covers/cover-2.webp',
  '/assets/covers/cover variations.webp',
  '/assets/covers/COVER TOWN 3.webp',
  '/assets/covers/cover drivethru.webp',
  '/assets/covers/cover Civil Registry.webp',
  '/assets/covers/cover (1).webp',
  '/assets/covers/city 6 cover.webp',
  '/assets/covers/brothel tales.webp',
  '/assets/covers/book cover.webp',
  '/assets/covers/book cover (1).webp',
];

const heroCarouselImageDimensions = {
  '/assets/covers/city 6 cover.webp': [232, 320],
  '/assets/covers/Into the Dwarf Fortress Book Cover.webp': [232, 320],
  '/assets/covers/dbb517_250-3-3-.webp': [241, 320],
};

function buildHeroCarousel() {
  document.querySelectorAll('.hero-carousel-row').forEach((row, rowIndex) => {
    row.classList.remove('is-ready');
    const firstImage = row.querySelector('img');
    const set = document.createElement('div');
    set.className = 'hero-carousel-set';
    const appendCover = (tileIndex) => {
      const image = tileIndex === 0 && firstImage ? firstImage : document.createElement('img');
      const imageSource = heroCarouselImagePool[(rowIndex * 3 + tileIndex) % heroCarouselImagePool.length];
      const [width, height] = heroCarouselImageDimensions[imageSource] || [247, 320];
      image.src = imageSource;
      image.width = width;
      image.height = height;
      image.alt = '';
      image.loading = 'eager';
      image.decoding = 'async';
      image.draggable = false;
      set.append(image);
      return image;
    };
    const image = appendCover(0);
    row.replaceChildren(set);
    const tileWidth = image.offsetWidth;
    const stageWidth = row.parentElement.clientWidth;
    const tileCount = Math.max(9, Math.ceil(stageWidth / Math.max(tileWidth, 1)) + 2);
    for (let tileIndex = 1; tileIndex < tileCount; tileIndex += 1) appendCover(tileIndex);
    const duplicate = set.cloneNode(true);
    duplicate.querySelectorAll('img').forEach((cover) => cover.removeAttribute('fetchpriority'));
    row.append(duplicate);
    row.classList.add('is-ready');
  });
}

buildHeroCarousel();
const heroCarouselStage = document.querySelector('.hero-carousel-stage');
if (heroCarouselStage && 'ResizeObserver' in window) {
  let previousStageWidth = heroCarouselStage.clientWidth;
  const heroResizeObserver = new ResizeObserver(() => {
    const stageWidth = heroCarouselStage.clientWidth;
    if (stageWidth === previousStageWidth) return;
    previousStageWidth = stageWidth;
    buildHeroCarousel();
  });
  heroResizeObserver.observe(heroCarouselStage);
}
