// Shared page-level checks for the GitHub CDP and DEUS Playwright transports.
// The test fixture has three commits, two on the last day.
(function (phase, expectedTheme) {
  'use strict';
  const check = (condition, message) => { if (!condition) throw new Error(message); };
  const q = selector => document.querySelector(selector);
  const payload = JSON.parse(q('#chart-data').textContent);
  const backgrounds = {'github-compact':'#0d1117', 'github-light':'#ffffff'};
  check(Object.hasOwn(backgrounds, expectedTheme), 'Unknown expected theme');
  check(payload.theme.background === backgrounds[expectedTheme], 'Wrong fixture theme');
  function ranges(mobile) {
    for (const range of [30, 90, 365]) {
      q('button[data-range="' + range + '"]').click();
      check(q('button[aria-pressed="true"]')?.dataset.range === String(range), 'Active range ' + range);
      check(q('#stat-total').textContent === '3', 'Total ' + range);
      check(location.hash === '#' + range + 'd', 'Hash ' + range);
      check(q('#stat-peak').textContent.includes('2'), 'Peak ' + range);
      check(q('#chart [data-chart-series="daily-bars"]'), 'Daily bars ' + range);
      check(q('#chart [data-series="trend"]'), 'Trend ' + range);
      check(q('#chart #bg stop:last-child')?.getAttribute('stop-color') === backgrounds[expectedTheme], 'Rendered theme ' + range);
      if (mobile) {
        const scroller = q('#chart-scroll');
        check(document.documentElement.scrollWidth <= 391, 'Mobile body overflow ' + range);
        check(scroller.scrollWidth > scroller.clientWidth, 'Mobile chart compressed ' + range);
        check(q('#chart').getAttribute('aria-label'), 'Missing SVG accessible label ' + range);
      }
    }
  }
  if (phase === 'desktop') {
    check(innerWidth === 1280, 'Desktop viewport');
    ranges(false);
    const chart = q('#chart'), r = chart.getBoundingClientRect(), l = payload.layout;
    const x = r.left + r.width * (l.width - l.pad.right - 0.1) / l.width;
    chart.dispatchEvent(new PointerEvent('pointermove', {clientX:x, clientY:r.top+60, bubbles:true}));
    check(getComputedStyle(q('#tooltip')).display === 'block', 'Tooltip not visible');
    check(/>Daily<\/span><b>2<\/b>/.test(q('#tooltip').innerHTML), 'Tooltip daily value');
    check(/>7d trend<\/span><b>/.test(q('#tooltip').innerHTML), 'Tooltip trend');
  } else if (phase === 'mobile') {
    const scroller = q('#chart-scroll');
    check(innerWidth === 390, 'Mobile viewport');
    check(document.documentElement.scrollWidth <= 391, 'Mobile body overflow');
    check(q('#chart').getBoundingClientRect().width > scroller.clientWidth, 'Mobile chart width');
    check(scroller.scrollWidth > scroller.clientWidth && scroller.scrollLeft > 0, 'Mobile scroll');
    check(getComputedStyle(q('#chart-scroll-hint')).display !== 'none', 'Scroll hint');
    check(scroller.tabIndex === 0 && q('#chart').getAttribute('aria-label'), 'Mobile accessibility');
    ranges(true);
    q('button[data-range="90"]').focus();
    check(document.activeElement?.dataset.range === '90', 'Keyboard focus');
  } else if (phase === 'keyboard') {
    check(location.hash === '#90d' && q('button[data-range="90"]').getAttribute('aria-pressed') === 'true', 'Keyboard activation');
  } else {
    throw new Error('Unknown phase: ' + phase);
  }
  return phase + ':' + expectedTheme;
})
