import { renderDashboard, initDashboard } from "./dashboard.js";
import { renderSettings } from "./settings.js";
import { renderKeywordMappings } from "./keyword_mappings.js";
import { renderChartsPage } from "./charts.js";
import { $$, $ } from "../core/init.js";
import { renderScheduledTransactions } from "./chart_builders.js";
import { renderTransactions } from "./transactions.js";
import { state } from "../core/state.js";
import { updateTimeFilterUI } from "./time_filter.js";
import { resetForm, prefillLocation } from "./form.js";
import { registerSwitchView, setToolReturnView } from "../utils/swipe_navigation.js";

const lastNavSync = {};
const NAV_SYNC_COOLDOWN = 5 * 60 * 1000;
let viewNavigationStack = [];
let scheduledReturnView = 'settings';

function shouldSyncOnNav(key) {
    const now = Date.now();
    if (!lastNavSync[key] || now - lastNavSync[key] > NAV_SYNC_COOLDOWN) {
        lastNavSync[key] = now;
        return true;
    }
    return false;
}

/* ══════════════ NAVIGATION ══════════════ */

export function setupNavigation() {
    registerSwitchView(switchView);
    const dashAddBtn = $('#dash-add-btn');
    if (dashAddBtn) {
        dashAddBtn.addEventListener('click', () => switchView('add'));
    }

    initDashboard();

    if (!window.Android) {
        const syncCard = $('#android-sync-card');
        if (syncCard) {
            syncCard.style.display = 'none';
        }
        const syncNavCard = $('#sync-nav-card');
        if (syncNavCard) {
            syncNavCard.style.display = 'none';
        }
    }

    $$('.nav-btn').forEach(btn => {
        btn.addEventListener('click', async (e) => {
            document.body.classList.remove('swipe-anim-left', 'swipe-anim-right');
            $$('.view').forEach(v => v.classList.remove('no-fade'));
            const view = e.currentTarget.dataset.view;
            if (!view) return;
            // UI toggle
            switchView(view);
        });
    });

    window.addEventListener('popstate', (e) => {
        const targetView = (e.state && e.state.view)
            || window.location.hash.replace('#', '')
            || 'dashboard';
        const currentView = document.querySelector('.view.active')?.id.replace('view-', '');
        if (viewNavigationStack[viewNavigationStack.length - 1] === currentView) {
            viewNavigationStack.pop();
        }
        if (viewNavigationStack[viewNavigationStack.length - 1] !== targetView) {
            viewNavigationStack.push(targetView);
        }
        switchView(targetView, false);
    });

    const initialView = window.location.hash.replace('#', '') || 'dashboard';
    viewNavigationStack = [initialView];
    window.history.replaceState({ view: initialView }, '', `#${initialView}`);
    if (initialView !== 'dashboard') {
        setTimeout(() => switchView(initialView, false), 0);
    }
}

export function switchView(viewName, pushStateToHistory = true) {

    const activeViewEl = document.querySelector('.view.active');
    const previousViewId = activeViewEl ? activeViewEl.id.replace('view-', '') : null;
    
    if (previousViewId === viewName) {
        window.scrollTo({ top: 0, behavior: 'smooth' });
        return;
    }

    if (previousViewId) {
        state.scrollPositions = state.scrollPositions || {};
        state.scrollPositions[previousViewId] = window.scrollY || document.documentElement.scrollTop;
    }

    // Remember where Scheduler was opened from so its back arrow returns
    // to the originating surface (Dashboard Tools or Settings Tools).
    if (viewName === 'scheduled' && previousViewId && previousViewId !== 'scheduled') {
        scheduledReturnView = ['dashboard', 'settings'].includes(previousViewId)
            ? previousViewId
            : 'settings';
    }

    if (['balance', 'split', 'activity', 'scheduled'].includes(viewName) &&
        ['dashboard', 'settings'].includes(previousViewId)) {
        setToolReturnView(previousViewId);
    }

    const leavingAdd = previousViewId === 'add' && viewName !== 'add';
    const enteringAdd = viewName === 'add' && previousViewId !== 'add';

    if (leavingAdd) {
        const editIdx = document.getElementById('edit-index') ? parseInt(document.getElementById('edit-index').value) : -1;
        const editSchedIdx = document.getElementById('edit-scheduled-index') ? parseInt(document.getElementById('edit-scheduled-index').value) : -1;
        if (editIdx >= 0 || editSchedIdx >= 0) {
            if (typeof resetForm === 'function') resetForm(true);
        }
    } else if (enteringAdd) {
        const editIdx = document.getElementById('edit-index') ? parseInt(document.getElementById('edit-index').value) : -1;
        const editSchedIdx = document.getElementById('edit-scheduled-index') ? parseInt(document.getElementById('edit-scheduled-index').value) : -1;
        if (editIdx < 0 && editSchedIdx < 0) {
            if (typeof resetForm === 'function') resetForm();
        }
    }

    if (pushStateToHistory) {
        const currentPath = window.location.hash.replace('#', '') || 'dashboard';
        if (currentPath !== viewName) {
            window.history.pushState({ view: viewName }, '', `#${viewName}`);
            if (viewNavigationStack[viewNavigationStack.length - 1] !== viewName) {
                viewNavigationStack.push(viewName);
            }
        }
    }

    if (viewName !== 'add') state.previousView = viewName;
    $$('.nav-btn').forEach(b => b.classList.remove('active'));
    $$(`.nav-btn[data-view="${viewName}"]`).forEach(b => b.classList.add('active'));
    if (['about', 'account', 'backups', 'syncing', 'scheduled', 'categories', 'txnmodes', 'locations', 'visibility', 'keyword-mappings', 'auto-tagging', 'activity', 'trash-retention'].includes(viewName)) {
        $$('.bottom-nav .nav-btn[data-view="settings"]').forEach(b => b.classList.add('active'));
    }
    if (viewName === 'split' || viewName === 'balance' || viewName === 'activity') {
        const fallbackNav = (previousViewId === 'settings' || window.location.hash.includes('settings')) ? 'settings' : 'dashboard';
        $$(`.bottom-nav .nav-btn[data-view="${fallbackNav}"]`).forEach(b => b.classList.add('active'));
    }
    $$('.view').forEach(v => v.classList.remove('active'));
    $(`#view-${viewName}`)?.classList.add('active');

    if (viewName === 'add') {
        const editIdx = document.getElementById('edit-index') ? parseInt(document.getElementById('edit-index').value) : -1;
        const editSchedIdx = document.getElementById('edit-scheduled-index') ? parseInt(document.getElementById('edit-scheduled-index').value) : -1;
        if (editIdx < 0 && editSchedIdx < 0 && typeof prefillLocation === 'function') {
            prefillLocation({ explicit: true });
        }
    }



    // Update global timeline header based on view
    const globalTimeFilter = document.getElementById('global-time-filter');
    const globalTimeTabs = document.getElementById('global-time-tabs');
    const timePrevYear = document.getElementById('time-prev-year');
    const timeNextYear = document.getElementById('time-next-year');
    const globalTimeNav = document.getElementById('global-time-nav');

    if (globalTimeFilter) {
        // Clear any old inline displays
        globalTimeFilter.style.display = '';
        if (globalTimeTabs) globalTimeTabs.style.display = '';
        if (timePrevYear) timePrevYear.style.display = '';
        if (timeNextYear) timeNextYear.style.display = '';

        if (viewName === 'add') {
            globalTimeFilter.classList.remove('collapsed');
            if (globalTimeTabs) globalTimeTabs.classList.add('collapsed');
            if (globalTimeNav) globalTimeNav.style.visibility = 'visible';
            if (timePrevYear) timePrevYear.classList.remove('collapsed');
            if (timeNextYear) timeNextYear.classList.remove('collapsed');
            updateTimeFilterUI();
        } else if (['dashboard', 'transactions', 'charts'].includes(viewName)) {
            globalTimeFilter.classList.remove('collapsed');
            if (globalTimeTabs) globalTimeTabs.classList.remove('collapsed');
            if (timePrevYear) timePrevYear.classList.add('collapsed');
            if (timeNextYear) timeNextYear.classList.add('collapsed');
            updateTimeFilterUI();
        } else {
            globalTimeFilter.classList.add('collapsed');
        }
    }
    // Close mobile sidebar
    $('#sidebar')?.classList.remove('open');

    // Rebuild charts / tables when entering views
    if (viewName === 'dashboard') renderDashboard();
    if (viewName === 'charts') renderChartsPage();
    if (viewName === 'transactions') renderTransactions();
    if (['settings', 'categories', 'txnmodes', 'locations', 'backups', 'keyword-mappings', 'auto-tagging', 'trash-retention'].includes(viewName)) {
        renderSettings();
        if (viewName === 'keyword-mappings') {
            renderKeywordMappings();
        }
        if (typeof window.syncCloudDataInBackground === 'function') {
            if (['settings', 'backups', 'keyword-mappings', 'auto-tagging'].includes(viewName) && previousViewId !== viewName) {
                if (shouldSyncOnNav('user_settings.json')) {
                    window.syncCloudDataInBackground(['user_settings.json']);
                }
            } else if (['categories', 'txnmodes'].includes(viewName) && previousViewId !== viewName) {
                if (shouldSyncOnNav('metadata.csv')) {
                    window.syncCloudDataInBackground(['metadata.csv']);
                }
            }
        }
    }
    if (viewName === 'scheduled') {
        renderScheduledTransactions();
        if (previousViewId !== 'scheduled' && typeof window.syncCloudDataInBackground === 'function') {
            if (shouldSyncOnNav('scheduled_transaction.csv')) {
                window.syncCloudDataInBackground(['scheduled_transaction.csv']);
            }
        }
    }
    if (viewName === 'activity') {
        import('./activity.js').then(m => m.renderActivityHistory());
        // Always check for newer remote activity_history.json when entering the view
        // (uses a lightweight md5Hash check and skips download when unchanged).
        if (typeof window.syncCloudDataInBackground === 'function') {
            window.syncCloudDataInBackground(['activity_history.json']);
        }
    }
    if (viewName === 'split') {
        import('./split_tool.js').then(m => m.renderSplitTool());
    }
    if (viewName === 'balance') {
        if (!state.balanceLoaded) {
            const tbody = document.getElementById('balance-table-body');
            const addCard = document.querySelector('.add-data-point-card');
            if (tbody) tbody.innerHTML = '<tr><td colspan="8"><div class="page-loading-state"><span class="loading-spinner" aria-hidden="true"></span><span>Loading balance data…</span></div></td></tr>';
            if (addCard) addCard.style.setProperty('display', 'none', 'important');
            import('../services/storage.js').then(async (storage) => {
                const loader = document.getElementById('loader');
                const loaderText = document.getElementById('loader-text');
                if (loader && loaderText) {
                    loaderText.innerHTML = '<span class="loading-spinner" aria-hidden="true"></span><span>Loading balance data…</span>';
                    loader.style.display = 'flex';
                }
                try {
                    await storage.loadBalanceCSV();
                    import('./balance.js?v=4').then(m => m.renderBalanceTracker());
                    storage.syncCloudDataInBackground(['balance.csv']);
                } catch (error) {
                    console.error('Failed to load balance data:', error);
                    if (tbody) tbody.innerHTML = '<tr><td colspan="8"><div class="page-loading-state">Could not load balance data. Please retry.</div></td></tr>';
                } finally {
                    if (loader) loader.style.display = 'none';
                }
            });
        } else {
            import('./balance.js?v=4').then(m => m.renderBalanceTracker());
            if (previousViewId !== 'balance' && typeof window.syncCloudDataInBackground === 'function') {
                if (shouldSyncOnNav('balance.csv')) {
                    window.syncCloudDataInBackground(['balance.csv']);
                }
            }
        }
    }

    setTimeout(() => {
        if (state.scrollPositions && state.scrollPositions[viewName] !== undefined && previousViewId !== null) {
            window.scrollTo(0, state.scrollPositions[viewName]);
        } else {
            window.scrollTo(0, 0);
        }
    }, 10);
}

/** Navigate back to the actual view that opened the current tool. */
export function goBackView() {
    if (viewNavigationStack.length > 1) {
        window.history.back();
        return;
    }
    switchView('dashboard');
}

export function backFromScheduled() {
    const destination = ['dashboard', 'settings'].includes(scheduledReturnView)
        ? scheduledReturnView
        : 'settings';
    switchView(destination);
}

window.switchView = switchView;
window.goBackView = goBackView;
window.backFromScheduled = backFromScheduled;

