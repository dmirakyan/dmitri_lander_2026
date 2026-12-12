(() => {
  const byId = id => document.getElementById(id);
  const phone = window.matchMedia(byId('writing-review-styles').media);
  const feed = byId('drafts-view');
  const toolbar = feed?.querySelector('.feed-toolbar');
  const heading = feed?.querySelector('.feed-heading');
  const dialog = byId('approve-dialog');
  const form = byId('approve-form');
  const queueNew = byId('queue-new');
  if (!toolbar || !heading || !dialog || !form || !queueNew) return;

  function workspaceLink(label, hash, findTarget) {
    const link = document.createElement('a');
    link.textContent = label;
    link.href = hash;
    link.addEventListener('click', event => {
      if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const tab = document.querySelector('.tabs a[href="' + hash + '"]');
      if (!tab) return;
      event.preventDefault();
      tab.click();
      if (tab.getAttribute('aria-current') !== 'page') return;
      const target = findTarget();
      target.tabIndex = -1;
      target.focus({preventScroll: true});
      target.scrollIntoView({block: 'start'});
    });
    return link;
  }

  const filters = document.createElement('button');
  filters.type = 'button';
  filters.className = 'secondary review-filter-toggle';
  toolbar.id ||= 'draft-filters';
  filters.setAttribute('aria-controls', toolbar.id);
  filters.setAttribute('aria-expanded', 'false');
  heading.append(filters);

  const reviewLink = workspaceLink('Review drafts', '#feed', () => heading);
  reviewLink.className = 'review-drafts-link';
  queueNew.before(reviewLink);

  function updateFilters() {
    const active = [
      byId('feed-collection').value !== 'all',
      Boolean(byId('writer-filter').value),
      byId('feed-sort').value !== 'mixed',
      Boolean(byId('feed-search').value.trim())
    ].filter(Boolean).length;
    filters.textContent = active ? 'Filters (' + active + ')' : 'Filters';
    toolbar.hidden = phone.matches && filters.getAttribute('aria-expanded') === 'false';
  }
  function updateLayout() {
    filters.hidden = !phone.matches;
    reviewLink.hidden = !phone.matches || Number(byId('draft-count').textContent) === 0;
    updateFilters();
  }
  filters.addEventListener('click', () => {
    filters.setAttribute('aria-expanded', String(filters.getAttribute('aria-expanded') !== 'true'));
    updateFilters();
  });
  // The writing room restores saved filters and refreshes these counts after a review.
  new MutationObserver(updateFilters).observe(byId('selection-count'), {childList: true});
  new MutationObserver(updateLayout).observe(byId('draft-count'), {childList: true});
  phone.addEventListener('change', updateLayout);
  updateLayout();

  // Keep the original fields, submit button and approval handler in the same form.
  const dialogHeader = form.querySelector('.dialog-heading');
  const confirm = form.querySelector('button:not([type="button"])');
  if (!dialogHeader || !confirm) return;
  const title = dialogHeader.querySelector('h2');
  title.id ||= 'review-approval-title';
  dialog.setAttribute('aria-labelledby', title.id);
  const body = document.createElement('div');
  body.className = 'review-sheet-body';
  dialogHeader.after(body);
  while (body.nextSibling && body.nextSibling !== confirm) body.append(body.nextSibling);
  const footer = document.createElement('div');
  footer.className = 'review-sheet-footer';
  confirm.before(footer);
  footer.append(confirm);
  dialog.classList.add('review-sheet');
  new MutationObserver(() => {
    if (dialog.open) body.scrollTop = 0;
  }).observe(dialog, {attributes: true, attributeFilter: ['open']});

  const message = byId('message');
  let submittedId = '';
  let receiptTimeout;
  form.addEventListener('submit', () => {
    submittedId = phone.matches ? byId('approve-id').value : '';
  });
  dialog.addEventListener('cancel', () => { submittedId = ''; });
  dialogHeader.querySelector('[data-close]')?.addEventListener('click', () => { submittedId = ''; });
  // Show a receipt only after the refreshed queue contains the submitted draft.
  new MutationObserver(() => {
    if (!submittedId || dialog.open) return;
    const selector = '[data-id="' + CSS.escape(submittedId) + '"]';
    submittedId = '';
    if (!phone.matches || !byId('queue').querySelector(selector)) return;
    const queueLink = workspaceLink('View in queue', '#queue', () => byId('queue').querySelector(selector) || byId('queue-view'));
    queueLink.addEventListener('click', () => message.classList.remove('review-receipt'));
    message.replaceChildren('Added to queue.', queueLink);
    message.classList.add('review-receipt');
    clearTimeout(receiptTimeout);
    receiptTimeout = setTimeout(() => message.classList.remove('review-receipt'), 5000);
  }).observe(message, {childList: true});
})();
