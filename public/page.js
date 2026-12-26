'use strict';
for (const button of document.querySelectorAll('[data-copy]')) {
  if (!navigator.clipboard) continue; // not offered without HTTPS; the text can still be selected
  button.hidden = false;
  button.addEventListener('click', async () => {
    const label = button.textContent;
    try { await navigator.clipboard.writeText(document.getElementById(button.dataset.copy).textContent); button.textContent = 'Copied'; } catch (e) { button.textContent = 'Select the key and copy it'; }
    setTimeout(() => { button.textContent = label; }, 2500);
  });
}
for (const form of document.querySelectorAll('form[data-ask]')) {
  form.addEventListener('submit', e => { if (!window.confirm(form.dataset.ask)) e.preventDefault(); });
}
