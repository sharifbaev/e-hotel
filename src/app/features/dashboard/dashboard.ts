import { Component, computed, inject, signal } from '@angular/core';
import { rxResource } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { TranslocoPipe } from '@jsverse/transloco';
import { DatePicker } from 'primeng/datepicker';
import { Dialog } from 'primeng/dialog';
import { catchError, forkJoin, map, of } from 'rxjs';
import { BookService } from '../../core/data/book.service';
import { DebtsService } from '../../core/data/debts.service';
import { GuestsService } from '../../core/data/guests.service';
import { APP_TODAY } from '../../core/api/mock-api';
import { DashboardService } from '../../core/data/dashboard.service';
import { ExpensesService } from '../../core/data/expenses.service';
import { BreakpointService } from '../../core/layout/breakpoint.service';
import { DashboardMode, RoomStatus } from '../../core/models';
import { addDays, formatSum, isoToLocalDate, localDateToIso } from '../../shared/format/format';
import { DayMonthPipe, PluralPipe, SumPipe } from '../../shared/format/format.pipes';
import { PayBadge } from '../../shared/ui/status/badges';
import { EmptyState } from '../../shared/ui/empty-state/empty-state';
import { ROOM_TONE } from '../../shared/ui/status/status-styles';
import { FinanceChart } from './finance-chart';

interface Kpi {
  label: string;
  value: string;
  /** Денежное значение (полная сумма) — шрифт чуть меньше, чтобы число помещалось. */
  money?: boolean;
  /** Сумма от 100 млн — показывается в миллионах, подпись «млн» добавляет шаблон. */
  mln?: boolean;
  note: string;
  noteParams?: Record<string, unknown>;
  noteClass: string;
  glyph: string;
  iconBg: string;
  iconFg: string;
  link: string;
  /** Query-параметры ссылки (например, вкладка «Долги»). */
  query?: Record<string, string>;
  /** Карточка открывает окно вместо перехода (Прибыль → откуда доход). */
  action?: 'income';
  /** Мобильная карточка на всю ширину. */
  wide?: boolean;
}

const FUND_ORDER: RoomStatus[] = ['busy', 'free', 'clean', 'repair'];
/** Цвета полосы — те же, что у точек статусов в карточках и в «Номерах». */
const FUND_BAR: Record<RoomStatus, string> = {
  busy: ROOM_TONE.busy.dot,
  free: ROOM_TONE.free.dot,
  clean: ROOM_TONE.clean.dot,
  repair: ROOM_TONE.repair.dot,
};

@Component({
  selector: 'app-dashboard',
  imports: [
    FormsModule,
    RouterLink,
    TranslocoPipe,
    DatePicker,
    Dialog,
    PayBadge,
    FinanceChart,
    SumPipe,
    DayMonthPipe,
    PluralPipe,
    EmptyState,
  ],
  templateUrl: './dashboard.html',
})
export class DashboardPage {
  private readonly dashboard = inject(DashboardService);
  private readonly expensesApi = inject(ExpensesService);
  private readonly debtsApi = inject(DebtsService);
  private readonly bookApi = inject(BookService);
  private readonly guestsApi = inject(GuestsService);
  protected readonly bp = inject(BreakpointService);
  protected readonly today = inject(APP_TODAY);

  protected readonly modes: DashboardMode[] = ['week', 'month', 'period'];
  protected readonly mode = signal<DashboardMode>('week');
  protected readonly periodFrom = signal<Date | null>(isoToLocalDate(addDays(this.today, -14)));
  protected readonly periodTo = signal<Date | null>(isoToLocalDate(this.today));

  /** Границы выбранного периода (ISO). */
  protected readonly range = computed(() => {
    const mode = this.mode();
    if (mode === 'week') {
      return { from: addDays(this.today, -6), to: this.today };
    }
    if (mode === 'month') {
      return { from: `${this.today.slice(0, 8)}01`, to: this.today };
    }
    let from = localDateToIso(this.periodFrom()) ?? addDays(this.today, -14);
    let to = localDateToIso(this.periodTo()) ?? this.today;
    if (from > to) {
      [from, to] = [to, from];
    }
    return { from, to };
  });

  private readonly summaryRes = rxResource({
    params: () => this.range(),
    stream: ({ params }) => this.dashboard.summary(params.from, params.to),
  });

  private readonly expensesRes = rxResource({
    stream: () => this.expensesApi.recent(4),
  });

  protected readonly loading = computed(() => this.summaryRes.isLoading());
  protected readonly summary = computed(() =>
    this.summaryRes.hasValue() ? this.summaryRes.value() : null,
  );
  protected readonly recentExpenses = computed(() =>
    this.expensesRes.hasValue() ? this.expensesRes.value() : [],
  );
  protected readonly expensesLoading = computed(() => this.expensesRes.isLoading());
  /** Ошибка загрузки (вместо «нет данных» показываем текст об ошибке). */
  protected readonly loadFailed = computed(() => !!this.summaryRes.error());
  protected readonly expensesFailed = computed(() => !!this.expensesRes.error());
  /** За период есть хоть один доход или расход — иначе вместо графика текст «Нет данных». */
  protected readonly hasFinance = computed(() =>
    (this.summary()?.daily ?? []).some((d) => d.revenue || d.expenses),
  );

  /** Открытые долги сейчас (GET /debts): сумма и количество. null — нет доступа / ошибка. */
  private readonly debtsRes = rxResource({
    stream: () =>
      this.debtsApi.list().pipe(
        map((list) => ({ total: list.reduce((s, d) => s + d.sum, 0), count: list.length })),
        catchError(() => of(null)),
      ),
  });
  protected readonly debts = computed(() => (this.debtsRes.hasValue() ? this.debtsRes.value() : null));

  /** Проживания гостей (даты заезда/выезда): текущие (GET /book) + выехавшие (GET /guests/archive). */
  private readonly staysRes = rxResource({
    stream: () =>
      forkJoin([
        this.bookApi.list().pipe(
          map((list) => list.map((e) => ({ checkin: e.reg.checkin, checkout: e.reg.checkout }))),
          catchError(() => of([])),
        ),
        this.guestsApi.archive().pipe(
          map((list) => list.map((g) => ({ checkin: g.checkin, checkout: g.checkout }))),
          catchError(() => of([])),
        ),
      ]).pipe(map(([current, archived]) => [...current, ...archived])),
  });

  /** Общее число гостей за выбранный период: проживание пересекается с периодом. */
  protected readonly guestsInPeriod = computed(() => {
    const fromServer = this.summary()?.totalGuests;
    if (typeof fromServer === 'number') {
      return fromServer;
    }
    if (!this.staysRes.hasValue()) {
      return null;
    }
    const { from, to } = this.range();
    return this.staysRes
      .value()
      // Проживающий ещё не выехал (checkout = null) — считаем, что он в отеле до сегодня.
      .filter(
        (g) =>
          (g.checkin ?? '').slice(0, 10) <= to &&
          (g.checkout ?? this.today).slice(0, 10) >= from,
      )
      .length;
  });

  protected readonly totals = computed(() => {
    const s = this.summary();
    const daily = s?.daily ?? [];
    const income = s?.income ?? null;
    // Доход: проживание + оплата долгов + доп. сервисы (оплаченные долги входят в прибыль).
    const revenue = income
      ? income.stay + income.debts + income.services
      : daily.reduce((sum, d) => sum + d.revenue, 0);
    const expenses = daily.reduce((sum, d) => sum + d.expenses, 0);
    return { revenue, expenses, days: daily.length, income };
  });

  // ----- Окно «Откуда прибыль» -----
  protected readonly incomeOpen = signal(false);
  /** Строки дохода с долей от общего дохода; null у суммы — сервер ещё не присылает разбивку. */
  protected readonly incomeRows = computed(() => {
    const { revenue, income } = this.totals();
    const rows: { key: string; hint: string; value: number | null; color: string }[] = [
      { key: 'stay', hint: 'stayHint', value: income ? income.stay : revenue, color: '#0F766E' },
      { key: 'debts', hint: 'debtsHint', value: income ? income.debts : null, color: '#E8A54B' },
      { key: 'services', hint: 'servicesHint', value: income ? income.services : null, color: '#3B6FE0' },
    ];
    return rows.map((r) => ({
      ...r,
      pct: revenue && r.value ? Math.round((r.value / revenue) * 100) : 0,
    }));
  });

  protected openKpi(k: Kpi, e: Event): void {
    if (k.action === 'income') {
      e.preventDefault();
      this.incomeOpen.set(true);
    }
  }

  protected readonly kpis = computed<Kpi[]>(() => {
    const s = this.summary();
    const { revenue, expenses, days } = this.totals();
    return [
      {
        label: 'dashboard.kpi.occupancy',
        value: s ? `${s.occupancy}%` : '',
        note: '',
        noteClass: '',
        glyph: '%',
        iconBg: '#E6F4F2',
        iconFg: '#0B5A54',
        link: '/rooms',
      },
      {
        label: 'dashboard.kpi.arrivalsDepartures',
        value: s ? `${s.arrivalsToday} / ${s.departuresToday}` : '',
        note: '',
        noteClass: '',
        glyph: '↘↗',
        iconBg: '#DCE7FD',
        iconFg: '#1E3A8A',
        link: '/rooms',
      },
      {
        label: 'dashboard.kpi.totalGuests',
        value: s && this.guestsInPeriod() !== null ? String(this.guestsInPeriod()) : '',
        note: '',
        noteClass: '',
        glyph: '∑',
        iconBg: '#F3E8FF',
        iconFg: '#6B21A8',
        link: '/rooms',
      },
      {
        label: 'dashboard.kpi.revenue',
        ...money(revenue),
        money: true,
        note: 'dashboard.kpi.revenueNote',
        noteParams: { days },
        noteClass: 'text-muted',
        glyph: '+',
        iconBg: '#E7F6EC',
        iconFg: '#166534',
        link: '/guests',
      },
      {
        label: 'dashboard.kpi.expenses',
        ...money(expenses),
        money: true,
        note: '',
        noteClass: '',
        glyph: '−',
        iconBg: '#FEECEB',
        iconFg: '#B42318',
        link: '/expenses',
      },
      {
        label: 'dashboard.kpi.debts',
        ...money(this.debts()?.total ?? 0),
        money: true,
        note: '',
        noteClass: '',
        glyph: '!',
        iconBg: '#FEF0C7',
        iconFg: '#B54708',
        link: '/payments',
        query: { tab: 'debts' },
      },
      {
        label: 'dashboard.kpi.profit',
        ...money(revenue - expenses),
        money: true,
        note: '',
        noteClass: '',
        glyph: '=',
        iconBg: revenue - expenses < 0 ? '#FEECEB' : '#E6F4F2',
        iconFg: revenue - expenses < 0 ? '#B42318' : '#0B5A54',
        link: '/payments',
        action: 'income',
      },
    ];
  });

  /** Мобильная версия показывает компактный набор карточек. */
  protected readonly mobileKpis = computed(() => {
    const k = this.kpis();
    return [
      k[0], // occupancy
      k[1], // arrivals/departures (уже объединены)
      { ...k[2], wide: true }, // totalGuests — во всю ширину, чтобы сетка 2×N была ровной
      { ...k[3], note: 'dashboard.kpi.sum', noteParams: {} }, // revenue
      k[4], // expenses
      // Долги и прибыль — последней парой.
      k[5], // debts
      k[6], // profit
    ];
  });

  protected readonly fund = computed(() => {
    const s = this.summary();
    const total = s?.totalRooms ?? 0;
    return FUND_ORDER.map((status) => {
      const count = s?.fund[status] ?? 0;
      return {
        status,
        count,
        pct: total ? (count / total) * 100 : 0,
        pctRound: total ? Math.round((count / total) * 100) : 0,
        bar: FUND_BAR[status],
        tint: ROOM_TONE[status].bg,
        fg: ROOM_TONE[status].fg,
      };
    });
  });

  protected setMode(mode: DashboardMode): void {
    this.mode.set(mode);
  }

  protected readonly skeletonRows = [0, 1, 2, 3];
}

/** Начиная с этой суммы карточка показывает миллионы («124,5 млн»), до неё — полную сумму. */
const MLN_FROM = 100_000_000;

/**
 * Значение денежной карточки: до 100 млн — полная сумма с разделителями («13 800 000»),
 * от 100 млн — в миллионах с одним знаком после запятой («124,5 млн», «125 млн»).
 * Отрицательная сумма (убыток) — со знаком «−».
 */
function money(value: number): { value: string; mln: boolean } {
  const sign = value < 0 ? '−' : '';
  const abs = Math.abs(value);
  if (abs < MLN_FROM) {
    return { value: sign + formatSum(abs), mln: false };
  }
  const tenths = Math.round(abs / 1e5);
  const whole = formatSum(Math.floor(tenths / 10));
  const frac = tenths % 10;
  return { value: sign + whole + (frac ? `,${frac}` : ''), mln: true };
}
