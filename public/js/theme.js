// EduLMS theme controller — persisted light/dark with system-preference
// fallback. The early inline script in each layout sets <html data-theme>
// before first paint; this file keeps toggle buttons in sync.
(function () {
    var root = document.documentElement;

    function current() {
        return root.getAttribute('data-theme') === 'dark' ? 'dark' : 'light';
    }

    function apply(t) {
        root.setAttribute('data-theme', t);
        try { localStorage.setItem('edulms-theme', t); } catch (e) { /* private mode */ }
        document.querySelectorAll('[data-theme-toggle]').forEach(function (btn) {
            var icon = btn.querySelector('i');
            if (icon) icon.className = t === 'dark' ? 'fas fa-sun' : 'fas fa-moon';
            btn.setAttribute('title', t === 'dark' ? 'Switch to light mode' : 'Switch to dark mode');
            btn.setAttribute('aria-label', btn.getAttribute('title'));
            btn.setAttribute('aria-pressed', t === 'dark' ? 'true' : 'false');
        });
    }

    window.themeToggle = function () {
        apply(current() === 'dark' ? 'light' : 'dark');
    };

    function init() {
        apply(current());
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }

    // Follow the OS only while the user has made no explicit choice
    if (window.matchMedia) {
        var mq = window.matchMedia('(prefers-color-scheme: dark)');
        var onChange = function (e) {
            var stored = null;
            try { stored = localStorage.getItem('edulms-theme'); } catch (err) { /* ignore */ }
            if (!stored) apply(e.matches ? 'dark' : 'light');
        };
        if (mq.addEventListener) mq.addEventListener('change', onChange);
        else if (mq.addListener) mq.addListener(onChange);
    }
})();