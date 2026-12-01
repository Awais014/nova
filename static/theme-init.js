try {
  if (localStorage.getItem('nova_theme') === 'dark') {
    document.documentElement.dataset.theme = 'dark';
  }
} catch (error) {
  console.warn('Unable to load saved theme preference.', error);
}
