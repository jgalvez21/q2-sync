// Before the page is drawn, so the window never shows in the other system's style.
if (new URLSearchParams(location.search).get('platform') === 'linux') document.documentElement.classList.add('linux');
