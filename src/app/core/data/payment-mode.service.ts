import { Service, inject, signal } from '@angular/core';
import { Observable, concatMap, map, tap } from 'rxjs';
import { PaymentMode } from '../models';
import { SettingsService } from './settings.service';

/** Ключ тестового режима (до API v1.8) — удаляем, если остался в браузере. */
const LEGACY_TEST_KEY = 'hotelos.test.paymentMode';

/**
 * Режим оплаты при выселении: «По тарифу» (по умолчанию) или «Договорная».
 * Хранится в настройках отеля на сервере: `paymentMode` в GET/PUT /settings/hotel (API v1.8).
 */
@Service()
export class PaymentModeService {
  private readonly settings = inject(SettingsService);

  readonly mode = signal<PaymentMode>('standard');
  private loaded = false;

  constructor() {
    try {
      localStorage.removeItem(LEGACY_TEST_KEY);
    } catch {
      // Хранилище недоступно — удалять нечего.
    }
  }

  /** Один запрос за сессию; при ошибке повторится при следующем вызове. */
  ensureLoaded(): void {
    if (this.loaded) {
      return;
    }
    this.loaded = true;
    this.settings.getHotel().subscribe({
      next: (h) => this.mode.set(h.paymentMode === 'contract' ? 'contract' : 'standard'),
      error: () => (this.loaded = false),
    });
  }

  save(mode: PaymentMode): Observable<PaymentMode> {
    return this.settings.getHotel().pipe(
      concatMap((h) => this.settings.saveHotel({ ...h, paymentMode: mode })),
      map((h) => (h.paymentMode === 'contract' ? 'contract' : 'standard') as PaymentMode),
      tap((m) => this.mode.set(m)),
    );
  }
}
