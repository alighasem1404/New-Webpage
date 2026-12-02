function initializeFireflies() {
  const field = document.querySelector('#book-fireflies');
  if (!field) return;
  const points = [
    [-37, -29, 18, 24, 42, -8, -18, 38], [24, -38, -26, -4, 39, 28, -43, -19], [-8, 32, 43, -24, -34, -11, 21, 41], [42, 13, -31, 33, 12, -42, -40, 6], [-44, 6, 28, -34, 35, 21, -17, -42], [8, -46, 44, 7, -25, 38, 31, -17], [-29, 40, 5, -27, 43, 16, -38, -21], [35, -18, -42, 25, 9, 44, 27, -39], [-4, -13, 33, 42, -44, 18, 18, -40], [46, 35, -18, -36, 26, -5, -39, 29], [-22, -41, 37, 22, -35, 2, 15, 45], [17, 24, -39, -13, 41, -32, -9, 39], [-41, -17, 14, 42, 36, -27, -25, 9], [29, 44, -34, -22, 6, 31, 43, -7], [-12, 7, 45, -41, -43, -28, 22, 35]
  ];
  const style = document.createElement('style');
  style.dataset.fireflies = 'book';
  points.forEach((path, index) => {
    const firefly = document.createElement('span');
    firefly.className = 'firefly';
    firefly.style.animationDelay = `${(index * 0.43).toFixed(2)}s`;
    firefly.style.animationDuration = `${12 + (index % 6) * 2}s`;
    const [x1, y1, x2, y2, x3, y3, x4, y4] = path;
    style.textContent += `@keyframes bookFireflyMove${index}{0%{transform:translate(${x1}vw,${y1}vh) scale(.65)}33%{transform:translate(${x2}vw,${y2}vh) scale(1.1)}66%{transform:translate(${x3}vw,${y3}vh) scale(.8)}100%{transform:translate(${x4}vw,${y4}vh) scale(1.25)}}`;
    firefly.style.animationName = `bookFireflyMove${index}`;
    field.append(firefly);
  });
  document.head.append(style);
}

initializeFireflies();
