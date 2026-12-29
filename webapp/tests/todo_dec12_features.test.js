import { state } from '../js/core/state.js';
import { editScheduledTransaction } from '../js/utils/helpers.js';
import { renderScheduledTransactions, startScheduledInlineEdit, isScheduledInlineEditModified } from '../js/ui/chart_builders.js';
import { getFilteredExpenses, hasActiveFilters, clearAllFilters } from '../js/ui/filters.js';
import { renderSmsSuggestions } from '../js/ui/form.js';

describe('2026.12.12 TODO features & bugfixes', () => {
    beforeEach(() => {
        document.body.innerHTML = '';
        state.expenses = [];
        state.scheduledTransactions = [];
        state.rawSmsTransactions = [];
        state.pendingSmsTransactions = [];
        state.categories = ['🍜 Food', '🎁 Shopping'];
        state.txnModes = ['📱 UPI', '💳 Card'];
        state.txnTypes = ['Expense', 'Refund', 'Income', 'Investment', 'Transfer'];
        state.timeMode = 'all';
        state.inlineEditSchedIdx = null;
        state.filterScheduleId = null;
        state.filterScheduleLabel = '';
    });

    describe('Scheduled Refund Edit & Quick-Edit Amount/Type Preservation', () => {
        it('editScheduledTransaction populates negative amount and Refund txnType', async () => {
            document.body.innerHTML = `
                <input id="edit-scheduled-index" value="-1" />
                <input id="edit-index" value="-1" />
                <input id="input-amount" value="" />
                <input id="input-currency" value="INR" />
                <input id="input-date" value="" />
                <input id="input-category" value="" />
                <input id="input-transaction-type" value="Expense" />
                <input id="input-txn-type" value="" />
                <input id="input-note" value="" />
                <div id="category-chips"></div>
                <div id="txntype-chips">
                    <span class="chip active" data-value="Expense">Expense</span>
                    <span class="chip" data-value="Refund">Refund</span>
                </div>
                <div id="txnmode-chips"></div>
                <div id="form-title"></div>
                <button id="btn-submit"></button>
                <button id="btn-cancel"></button>
                <section id="view-add"></section>
                <section id="view-scheduled"></section>
            `;

            state.scheduledTransactions = [{
                id: 'sched_refund_1',
                amount: -250,
                amountExpression: '',
                currency: 'INR',
                category: '🎁 Shopping',
                txnType: 'Refund',
                txnMode: '💳 Card',
                note: 'Cashback',
                frequency: 'monthly',
                recur_day: 5,
                start_date: '2026-12-05',
                next_run_date: '2026-12-05'
            }];

            await editScheduledTransaction(0);

            expect(document.getElementById('input-amount').value).toBe('-250.00');
            expect(document.getElementById('input-transaction-type').value).toBe('Refund');
            const activeChip = document.querySelector('#txntype-chips .chip.active');
            expect(activeChip.dataset.value).toBe('Refund');
        });

        it('scheduled quick-edit renders negative amount for Refund and marks unmodified initially', () => {
            Object.defineProperty(window, 'innerWidth', { writable: true, configurable: true, value: 1200 });
            document.body.innerHTML = `<table><tbody id="scheduled-tbody"></tbody></table>`;

            state.scheduledTransactions = [{
                id: 'sched_refund_2',
                amount: -199.5,
                amountExpression: '',
                currency: 'INR',
                category: '🎁 Shopping',
                txnType: 'Refund',
                txnMode: '📱 UPI',
                note: 'Monthly refund',
                frequency: 'monthly',
                recur_day: 1,
                next_run_date: '2026-12-01'
            }];

            startScheduledInlineEdit(0);

            const amtInput = document.getElementById('sched-inline-amount-0');
            const typeSelect = document.getElementById('sched-inline-type-0');
            expect(amtInput.value).toBe('-199.50');
            expect(typeSelect.value).toBe('Refund');
            expect(isScheduledInlineEditModified(0)).toBe(false);
        });
    });

    describe('Transactions Page: Filter by Amount & Schedule ID', () => {
        beforeEach(() => {
            document.body.innerHTML = `
                <select id="filter-category"><option value="">All</option></select>
                <select id="filter-type"><option value="">All</option></select>
                <select id="filter-transaction-type"><option value="">All</option></select>
                <select id="filter-location"><option value="">All</option></select>
                <select id="filter-tag"><option value="">All</option></select>
                <input id="filter-amount-min" value="" />
                <input id="filter-amount-max" value="" />
                <input id="filter-search" value="" />
                <button id="btn-clear-filters" disabled></button>
                <div id="schedule-filter-banner" class="hidden"><span id="schedule-filter-label"></span></div>
                <table><tbody id="all-tbody"></tbody></table>
            `;

            state.expenses = [
                { date: '2026-12-01', amount: 150, category: '🍜 Food', txnType: 'Expense', txnMode: '📱 UPI', note: 'Lunch', txnId: '__SCHEDULER_schedA_2026-12-01' },
                { date: '2026-12-02', amount: -500, category: '🎁 Shopping', txnType: 'Refund', txnMode: '💳 Card', note: 'Jacket refund', txnId: 'TXN999|__SCHEDULER_schedA_2026-12-02' },
                { date: '2026-12-03', amount: 1200, category: '🎁 Shopping', txnType: 'Expense', txnMode: '💳 Card', note: 'Shoes', txnId: '__SCHEDULER_schedB_2026-12-03' },
                { date: '2026-12-04', amount: 75, category: '🍜 Food', txnType: 'Expense', txnMode: '📱 UPI', note: 'Coffee', txnId: '' }
            ];
        });

        it('filters transactions by min and max amount (using absolute amount)', () => {
            document.getElementById('filter-amount-min').value = '100';
            document.getElementById('filter-amount-max').value = '600';

            expect(hasActiveFilters()).toBe(true);
            const filtered = getFilteredExpenses();
            expect(filtered.map(e => e.note)).toEqual(['Lunch', 'Jacket refund']);

            clearAllFilters();
            expect(document.getElementById('filter-amount-min').value).toBe('');
            expect(document.getElementById('filter-amount-max').value).toBe('');
            expect(hasActiveFilters()).toBe(false);
        });

        it('filters transactions created by a specific scheduled transaction ID', () => {
            state.filterScheduleId = 'schedA';
            state.filterScheduleLabel = 'Lunch & Refund';

            expect(hasActiveFilters()).toBe(true);
            const filtered = getFilteredExpenses();
            expect(filtered.map(e => e.note)).toEqual(['Lunch', 'Jacket refund']);

            clearAllFilters();
            expect(state.filterScheduleId).toBeNull();
            expect(hasActiveFilters()).toBe(false);
        });
    });

    describe('Original SMS/Email Content Preview on Suggestions', () => {
        it('renders a collapsible original message preview when txn.body is present', () => {
            document.body.innerHTML = `
                <input id="input-date" value="2026-12-12" />
                <div id="sms-suggestions-container" style="display: none;">
                    <div id="sms-suggestions-list"></div>
                </div>
            `;

            localStorage.setItem('expman_sms_txn_cache', JSON.stringify([{
                date: '2026-12-12',
                amount: 420,
                merchant: 'Swiggy',
                source: 'SMS: HDFCBK',
                transactionMode: 'UPI',
                txnType: 'Expense',
                body: 'INR 420.00 debited from A/c XX1234 to Swiggy on 12-12-26.'
            }]));

            renderSmsSuggestions();

            const previewBtn = document.querySelector('.btn-preview-suggestion');
            const rawBodyEl = document.querySelector('.suggestion-raw-body');
            expect(previewBtn).not.toBeNull();
            expect(rawBodyEl).not.toBeNull();
            expect(rawBodyEl.classList.contains('hidden')).toBe(true);
            expect(rawBodyEl.textContent).toContain('INR 420.00 debited');

            previewBtn.click();
            expect(rawBodyEl.classList.contains('hidden')).toBe(false);
            expect(previewBtn.getAttribute('aria-expanded')).toBe('true');
        });
    });
});
