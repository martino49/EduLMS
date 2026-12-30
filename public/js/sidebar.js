// EduLMS portal sidebar — mobile off-canvas toggle (shared by all role portals)
(function () {
    function sidebars() {
        return document.querySelectorAll('.portal-sidebar');
    }

    function closeAll() {
        sidebars().forEach(function (sb) { sb.classList.remove('open'); });
    }

    document.addEventListener('click', function (e) {
        var toggle = e.target.closest('[data-sb-toggle]');
        if (toggle) {
            sidebars().forEach(function (sb) { sb.classList.toggle('open'); });
            return;
        }
        // close after navigating, or when clicking outside the sidebar
        if (!e.target.closest('.portal-sidebar')) closeAll();
    });

    document.addEventListener('keydown', function (e) {
        if (e.key === 'Escape') closeAll();
    });

    // After navigation, keep the sidebar parked on the active item so the
    // current section stays visible without re-scrolling on every page.
    document.addEventListener('DOMContentLoaded', function () {
        try {
            var active = document.querySelector('.portal-sidebar .sb-item.active');
            if (active && typeof active.scrollIntoView === 'function') {
                active.scrollIntoView({ block: 'center', inline: 'nearest' });
            }
        } catch (e) { /* non-fatal */ }
    });
})();