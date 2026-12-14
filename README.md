# Acordes Acústicos

PWA estático, 100% client-side, para detectar tríades maiores e menores de
violão ou piano pelo microfone ou por arquivo local de áudio.

Sem backend, sem frameworks e sem dependências externas: HTML, CSS e
JavaScript vanilla.

## Arquivos

- `chords.js` — motor puro de DSP e lógica, sem DOM.
- `index.html` — interface mobile-first.
- `sw.js` — Service Worker com cache isolado pelo prefixo `acordes-pwa-`.
- `manifest.webmanifest` — manifesto compatível com subdiretório.
- `icon.svg`, `icon-192.png`, `icon-512.png` — ícones do PWA.

## Publicação no GitHub Pages

1. Crie um repositório público, por exemplo `acordes-pwa`.
2. Envie todos os arquivos desta pasta para a raiz do repositório.
   Os PNGs precisam ir como arquivos binários reais, não dentro de um zip.
3. Em **Settings → Pages**, publique a branch principal a partir da raiz.
4. O app ficará em `https://<usuario>.github.io/acordes-pwa/`.

O microfone exige HTTPS (o GitHub Pages já fornece) ou `localhost`.

## Privacidade e isolamento

- Nenhum áudio sai do aparelho.
- O histórico usa somente a chave `acordes-pwa:sessions` no `localStorage`.
- O Service Worker só apaga e lê caches com o prefixo `acordes-pwa-`,
  sem tocar em outros PWAs da mesma conta do GitHub Pages.

## Limites honestos

A detecção usa templates de 24 tríades maiores/menores. Funciona melhor em
arranjos acústicos limpos, um acorde por vez. Acordes com sétima, suspensos,
inversões complexas, distorção ou banda completa podem cair na tríade mais
próxima ou abaixo do limiar de confiança.
