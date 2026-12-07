(() => {
  'use strict';
  const collator = new Intl.Collator(document.documentElement.lang, {
    numeric: true,
    sensitivity: 'base',
  });

  for (const table of document.querySelectorAll('[data-spotify-tracks]')) {
    const controls = [...table.querySelectorAll('[data-track-sort]')];
    const body = table.tBodies[0];
    const rows = [...body.rows].map((row) => ({
      row,
      keys: [...row.cells].map((cell) => cell.textContent.trim()),
    }));
    const viewport = table.closest('.spotify-track-scroll');

    controls.forEach((control, column) => {
      control.disabled = false;
      control.addEventListener('click', () => {
        const heading = control.closest('th');
        const ascending = heading.getAttribute('aria-sort') !== 'ascending';
        for (const button of controls) {
          button.closest('th').removeAttribute('aria-sort');
          button.lastElementChild.textContent = '↕';
        }
        heading.setAttribute('aria-sort', ascending ? 'ascending' : 'descending');
        control.lastElementChild.textContent = ascending ? '↑' : '↓';

        const order = ascending ? 1 : -1;
        const sorted = rows.slice().sort((left, right) => {
          const a = left.keys[column];
          const b = right.keys[column];
          if (a === '—' || b === '—') return Number(a === '—') - Number(b === '—');
          return order * collator.compare(a, b);
        });
        body.append(...sorted.map(({ row }) => row));
        viewport.scrollTop = 0;
      });
    });
  }
})();
