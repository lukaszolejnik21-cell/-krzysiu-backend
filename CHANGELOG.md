# Zmiany

## 0.3.1
- Ograniczono buforowanie nadmiarowego body również dla transferu strumieniowego bez `Content-Length`.
- Dodano walidację limitów, modelu i timeoutu konfiguracji.
- `Retry-After` dla limitu zapytań odpowiada pozostałemu czasowi okna.
- Dodano testy izolacji limitów tokenów, współbieżności, timeoutu dostawcy i zbyt dużych odpowiedzi.
- Przeniesiono Blueprint do głównego `render.yaml` i ustawiono `rootDir: backend`.
- Usunięto przestarzałe `APP_ACCESS_TOKEN` z nowej konfiguracji Render; kod zachowuje zgodność migracyjną.

## 0.3.0
- Osobne tokeny urządzeń przez `APP_ACCESS_TOKENS`.
- Limity zapytań per token i limit równoległych wywołań modelu.
- Walidacja `Content-Type`, JSON, rozmiaru body i odpowiedzi upstream.
- Identyfikator żądania, timeout dostawcy i bezpieczniejsza obsługa błędów.
- Testy automatyczne.