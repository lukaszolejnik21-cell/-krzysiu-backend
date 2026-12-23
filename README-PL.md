# KRZYSIU — prywatny backend AI 0.3.1

Samodzielny tekstowy backend HTTP dla aplikacji Krzysiu. To robocza kopia źródeł przekazanych do audytu; nie oznacza wdrożenia produkcyjnego.

## Wymagania
- Node.js 20.6 lub nowszy.
- Dostawca API zgodny z endpointem Chat Completions.
- HTTPS poza środowiskiem lokalnym.

## Konfiguracja
1. W katalogu `backend` skopiuj `.env.example` do `.env`.
2. Wygeneruj losowy token dostępu (minimum 32 znaki; zalecane 64 znaki hex).
3. Ustaw `APP_ACCESS_TOKENS` jako listę tokenów oddzielonych przecinkami, najlepiej osobny token na urządzenie.
4. Ustaw `LLM_API_KEY`, `LLM_BASE_URL` i `LLM_MODEL` wyłącznie w środowisku serwera.
5. Nie commituj prawdziwego `.env` ani nie wklejaj sekretów do rozmowy.

`APP_ACCESS_TOKEN` jest obsługiwany przejściowo dla zgodności ze starszą konfiguracją. Usuń go po migracji na `APP_ACCESS_TOKENS`.

## Test lokalny
W katalogu `backend`: `npm run check`, `npm test`, `npm run start:local`.

Health check: `GET /health`.

Czat: `POST /v1/chat`, nagłówki `Authorization: Bearer <TOKEN>` i `Content-Type: application/json`, body `{"messages":[{"role":"user","content":"Cześć"}]}`.

## Render
Blueprint `render.yaml` znajduje się w katalogu głównym i wskazuje `rootDir: backend`. Ustaw `APP_ACCESS_TOKENS` oraz `LLM_API_KEY` jako sekrety w Render. Nie uruchamiaj usługi bez ustawionych sekretów.

## Ograniczenia
- Działa tylko tekstowy endpoint Chat Completions.
- Brak trwałej pamięci, PostgreSQL/pgvector, Voice Realtime, narzędzi Android i orkiestracji agentów.
- Rate limiting jest lokalny dla procesu i resetuje się po restarcie.
- Brak CORS jest celowy dla klienta natywnego; webowy HUD wymaga osobnego CORS z allowlistą.
- `/health` potwierdza działanie HTTP, nie dostępność LLM.
- Testy są automatyczne i używają atrap dostawcy; nie potwierdzają działania prawdziwego klucza API, Render ani telefonu.

## Status
17 testów jednostkowych zaliczonych w środowisku Node.js 22.