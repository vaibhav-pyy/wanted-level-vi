// Shows organiser logos from /assets/logos if present; otherwise a styled text badge.
export function setupLogos(root = document) {
  for (const slot of root.querySelectorAll('[data-logo]')) {
    const img = new Image();
    img.alt = slot.dataset.fallback;
    img.onload = () => { slot.replaceChildren(img); };
    img.onerror = () => { const s = document.createElement('span'); s.className = 'logo-text'; s.textContent = slot.dataset.fallback; slot.replaceChildren(s); };
    img.src = slot.dataset.logo;
  }
}
