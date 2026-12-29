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
})();