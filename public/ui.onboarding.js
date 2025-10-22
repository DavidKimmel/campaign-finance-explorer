// ui.onboarding.js
(function () {
  const modal = document.getElementById('onboardModal');
  if (!modal) return;

  const LS_KEY = 'cfeOnboardSeen';
  const helpBtn = document.getElementById('helpBtn');
  const btnCloseAll = modal.querySelectorAll('[data-ob-close]');
  const btnExplore = document.getElementById('obOpenExplore');
  const btnParty = document.getElementById('obOpenParty');
  const dontShow = document.getElementById('obDontShow');

  let lastFocus = null;

  function openModal() {
    if (!modal) return;
    lastFocus = document.activeElement;
    modal.classList.remove('ob-hidden');
    modal.querySelector('.ob-panel').setAttribute('tabindex', '-1');
    modal.querySelector('.ob-panel').focus();
    document.body.style.overflow = 'hidden';
  }

  function closeModal() {
    if (!modal) return;
    modal.classList.add('ob-hidden');
    document.body.style.overflow = '';
    if (dontShow && dontShow.checked) localStorage.setItem(LS_KEY, '1');
    if (lastFocus && typeof lastFocus.focus === 'function') lastFocus.focus();
  }

  function isSeen() { return localStorage.getItem(LS_KEY) === '1'; }

  // Show once on first load
  document.addEventListener('DOMContentLoaded', () => {
    if (!isSeen()) {
      // slight delay so layout is ready
      setTimeout(openModal, 150);
    }
  });

  // Hooks
  if (helpBtn) helpBtn.addEventListener('click', openModal);
  btnCloseAll.forEach(b => b.addEventListener('click', closeModal));
  modal.addEventListener('click', (e) => { if (e.target.classList.contains('ob-backdrop')) closeModal(); });
  document.addEventListener('keydown', (e) => {
    if (modal.classList.contains('ob-hidden')) return;
    if (e.key === 'Escape') closeModal();
    // very light focus trap
    if (e.key === 'Tab') {
      const focusables = modal.querySelectorAll('button,[href],input,select,textarea,[tabindex]:not([tabindex="-1"])');
      if (!focusables.length) return;
      const first = focusables[0], last = focusables[focusables.length - 1];
      if (e.shiftKey && document.activeElement === first) { last.focus(); e.preventDefault(); }
      else if (!e.shiftKey && document.activeElement === last) { first.focus(); e.preventDefault(); }
    }
  });

  // Tab shortcuts
  if (btnExplore) btnExplore.addEventListener('click', () => {
    document.querySelector('.tab[data-tab="explore"]')?.click();
    closeModal();
  });
  if (btnParty) btnParty.addEventListener('click', () => {
    document.querySelector('.tab[data-tab="party"]')?.click();
    closeModal();
  });
})();
