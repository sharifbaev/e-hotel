import { Service, inject } from '@angular/core';
import { Observable, concatMap, throwError } from 'rxjs';
import { ApiError, APP_TODAY } from '../api/mock-api';
import { BookEntry, RoomGuest } from '../models';
import { formatSum } from '../../shared/format/format';
import { BookService } from './book.service';

/** Ключ тестового режима (до API v1.8) — удаляем, если остался в браузере. */
const LEGACY_TEST_KEY = 'hotelos.test.transfers';

/** Дни между датами (только даты, без времени), 0 — в тот же день. */
function days(from: string, to: string): number {
  if (!from) {
    return 0;
  }
  const a = Date.UTC(+from.slice(0, 4), +from.slice(5, 7) - 1, +from.slice(8, 10));
  const b = Date.UTC(+to.slice(0, 4), +to.slice(5, 7) - 1, +to.slice(8, 10));
  return Math.max(0, Math.round((b - a) / 86_400_000));
}

/**
 * Перевод гостя в другой номер с сохранением прожитой суммы (API v1.8).
 * Перевод — POST /book/{id}/transfer; прожитое до перевода сервер присылает у гостя
 * в /rooms: `carried` (сумма) и `transferredAt` (дата перевода).
 * Итог к оплате = carried + стоимость за день × дни с даты перевода.
 */
@Service()
export class GuestTransferService {
  private readonly book = inject(BookService);
  private readonly today = inject(APP_TODAY);

  constructor() {
    try {
      localStorage.removeItem(LEGACY_TEST_KEY);
    } catch {
      // Хранилище недоступно — удалять нечего.
    }
  }

  /** Стоимость проживания на сегодня (минимум одни сутки) — для «К оплате». */
  accrued(g: RoomGuest): number {
    if (!g.transferredAt) {
      return g.sum * Math.max(1, days(g.checkin, this.today));
    }
    const carried = g.carried ?? 0;
    const n = days(g.transferredAt, this.today);
    return carried + g.sum * (carried > 0 ? n : Math.max(1, n));
  }

  /** Прожито на сегодня без округления до суток — столько перенесётся при переводе. */
  lived(g: RoomGuest): number {
    return g.transferredAt
      ? (g.carried ?? 0) + g.sum * days(g.transferredAt, this.today)
      : g.sum * days(g.checkin, this.today);
  }

  /** Расшифровка для подсказки: «600 000 + 300 000 × 2» или «300 000 × 3». */
  calc(g: RoomGuest): string {
    if (!g.transferredAt) {
      return `${formatSum(g.sum)} × ${Math.max(1, days(g.checkin, this.today))}`;
    }
    const carried = g.carried ?? 0;
    const n = days(g.transferredAt, this.today);
    if (carried > 0) {
      // В день перевода в новом номере ещё 0 суток — только прожитое.
      return n > 0 ? `${formatSum(carried)} + ${formatSum(g.sum)} × ${n}` : formatSum(carried);
    }
    return `${formatSum(g.sum)} × ${Math.max(1, n)}`;
  }

  /** Перевести гостя: новый номер и стоимость за день; прожитое считает и хранит сервер. */
  transfer(g: RoomGuest, from: string, to: string, rate: number): Observable<BookEntry> {
    return this.book.list().pipe(
      concatMap((list) => {
        const entry = list.find((e) => e.reg.doc === g.doc && e.reg.room === from);
        return entry
          ? this.book.transfer(entry.id, to, rate)
          : throwError(() => new ApiError('book.notFound'));
      }),
    );
  }
}
