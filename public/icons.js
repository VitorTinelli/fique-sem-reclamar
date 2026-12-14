const paths = {
  mail: '<rect x="2.5" y="4.5" width="19" height="15" rx="3"/><path d="m3.5 6 7.3 5.6a2 2 0 0 0 2.4 0L20.5 6"/>',
  lock: '<rect x="4.5" y="10" width="15" height="11" rx="2.5"/><path d="M7.5 10V7a4.5 4.5 0 1 1 9 0v3M12 15v2"/>',
  eye: '<path d="M2 12s3.7-7 10-7 10 7 10 7-3.7 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/>',
  blind: '<path d="M3 3l18 18M10 5.3Q17 4 22 12q-.85 1.6-2.7 3.5M6.5 6.8Q3.4 9.2 2 12s3.7 7 10 7q2.9 0 5.4-1.8M9.9 9.9a3 3 0 1 0 4.2 4.2"/>',
  help: '<circle cx="12" cy="12" r="9.5"/><path d="M9 9a3 3 0 1 1 4.7 2.48c-1.2.74-1.7 1.2-1.7 2.02M12 17h.01"/>',
  key: '<circle cx="15.5" cy="8.5" r="1"/><path d="M8.8 12.4a6.7 6.7 0 1 1 3 3L10 17H8v2H6v2H2.8v-3Z"/>',
  right: '<path d="M4 12h16m-7-7 7 7-7 7"/>',
  left: '<path d="M4 12h16M11 5l-7 7 7 7"/>',
  down: '<path d="m6 9 6 6 6-6"/>',
  close: '<path d="M5 5l14 14M19 5 5 19"/>',
  logout: '<path d="M10 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h5m5-15 6 6-6 6M21 12H9"/>',
  person: '<circle cx="12" cy="7.5" r="4"/><path d="M4.5 20.5v-1a5 5 0 0 1 5-5h5a5 5 0 0 1 5 5v1"/>',
  users: '<circle cx="9" cy="7.5" r="3.75"/><path d="M2 20v-.7a5 5 0 0 1 5-5h4a5 5 0 0 1 5 5v.7m0-16a3.75 3.75 0 0 1 0 7.1M18 15q4 1 4 5"/>',
  reset: '<path d="M3 4v6h6M3.4 10a9 9 0 1 1 .6 6"/>',
  history: '<path d="M3 4v6h6M3.4 10a9 9 0 1 1 .6 6M12 7v5l3 2"/>',
  play: '<path d="M6 4.8a1.25 1.25 0 0 1 1.9-1.1l12 7.2a1.25 1.25 0 0 1 0 2.2l-12 7.2A1.25 1.25 0 0 1 6 19.2z" fill="currentColor" stroke="none"/>',
  trophy: '<path d="M7 3h10v6a5 5 0 1 1-10 0ZM7 5H2q0 6 5.5 6M17 5h5q0 6-5.5 6M12 14v4m-4 3h8M10 20h4"/>',
  message: '<path d="M6 4h12a3 3 0 0 1 3 3v8a3 3 0 0 1-3 3H9l-6 3V7a3 3 0 0 1 3-3Z"/><path d="M8 9h8m-8 4h5"/>',
  plus: '<path d="M12 5v14M5 12h14"/>'
};

export function icon(name) {
  return `<svg aria-hidden="true" class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round">${paths[name]}</svg>`;
}

for (const el of document.querySelectorAll('[data-icon]')) {
  el.innerHTML = icon(el.dataset.icon);
}
