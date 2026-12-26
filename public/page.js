'use strict';
// navigator.clipboard only exists over HTTPS or at localhost, and the admin page is usually opened over plain
// HTTP on a home or office network. The older way, copying what is selected, works everywhere.
async function copy(source) {
  if (navigator.clipboard) try { await navigator.clipboard.writeText(source.textContent); return true; } catch (e) { /* not allowed: use the older way */ }
  const box = document.createElement('textarea');
  box.value = source.textContent; box.readOnly = true; box.className = 'trap';
  document.body.append(box);
  box.select();
  let done = false;
  try { done = document.execCommand('copy'); } catch (e) { /* not supported */ }
  box.remove();
  if (!done) window.getSelection().selectAllChildren(source); // left selected, ready for Ctrl+C
  return done;
}
for (const button of document.querySelectorAll('[data-copy]')) {
  const label = button.textContent;
  button.hidden = false;
  button.addEventListener('click', async () => {
    const done = await copy(document.getElementById(button.dataset.copy));
    button.focus();
    button.textContent = done ? 'Copied' : 'Selected. Press Ctrl+C to copy';
    setTimeout(() => { button.textContent = label; }, 2500);
  });
}
for (const form of document.querySelectorAll('form[data-ask]')) {
  form.addEventListener('submit', e => { if (!window.confirm(form.dataset.ask)) e.preventDefault(); });
}
