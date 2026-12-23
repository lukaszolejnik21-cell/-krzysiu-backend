# KRZYSIU Backend 0.3.1 — audyt kopii roboczej

## Pochodzenie
Pakiet 0.3.1 pochodzi z archiwum roboczego KRZYSIU Backend 0.3.1. Nie jest pełnym eksportem wcześniejszego repozytorium: brak historii Git, aplikacji Android, HUD i konfiguracji produkcyjnej. Kod został przeniesiony do repozytorium dopiero po utworzeniu inicjalnego commita.

## Mocne strony
- Klucz dostawcy LLM jest czytany z `LLM_API_KEY` na serwerze i nie jest zwracany klientowi.
- Token Bearer jest porównywany przez `crypto.timingSafeEqual`.
- `/v1/chat` wymaga tokenu, waliduje role i treść wiadomości oraz ogranicza historię i rozmiar body.
- Błędy dostawcy nie są ujawniane klientowi wprost.
- Dodano `X-Request-Id`, limity równoległości i rozmiaru odpowiedzi upstream.

## Ograniczenia i ryzyka
1. Token w aplikacji mobilnej może zostać wyodrębniony; osobny token na urządzenie ułatwia rotację, ale nie jest sprzętowym uwierzytelnieniem.
2. Limity są lokalne dla procesu; restart je zeruje, a wiele instancji nie współdzieli stanu.
3. Brak trwałej pamięci, bazy danych, embeddings/RAG i izolacji danych użytkownika.
4. Brak endpointu Voice Realtime i przepływu ephemeral credentials.
5. Brak rejestru narzędzi, autoryzacji działań Android, zatwierdzeń i orkiestracji agentów.
6. Brak CORS; webowy HUD wymaga allowlisty originów.
7. `/health` sprawdza proces HTTP, nie połączenie z LLM.
8. Nie przetestowano prawdziwego klucza API, wdrożenia Render ani klienta Android.

## Wyniki weryfikacji
- `node --check server.js`: PASS.
- `node --check server.test.js`: PASS.
- `npm test`: PASS — 17 testów, 0 błędów.
- Środowisko: Node.js v22.

## Zalecenia przed produkcją
1. W Render ustaw losowe `APP_ACCESS_TOKENS` (min. 32 znaki) i `LLM_API_KEY` jako sekrety.
2. Usuń starą zmienną `APP_ACCESS_TOKEN` po rotacji.
3. Dodaj CORS z dokładną allowlistą przed podłączeniem webowego HUD.
4. Przy wielu instancjach przenieś rate limiting do współdzielonego magazynu.
5. Pamięć i głos wdrażaj osobno z testami autoryzacji, retencji, usuwania danych i limitów kosztów.
6. Dla Voice Realtime wydawaj krótkotrwałe ephemeral credentials z backendu; nie umieszczaj klucza dostawcy w APK.
7. Autonomiczne akcje Android wymagają rejestru narzędzi, minimalnych uprawnień, dziennika, anulowania i zatwierdzeń.