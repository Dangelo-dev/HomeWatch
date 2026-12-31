# HomeWatch: lista de canais da família

Testa os canais brasileiros usando a internet da sua casa e guarda só os que funcionam.

## Como usar no Windows

1. Instale o [Node.js](https://nodejs.org), versão LTS, se ainda não tiver.
2. Abra `testar-canais.bat` com dois cliques e espere alguns minutos.
3. Abra `lista/canais.m3u` no [VLC](https://www.videolan.org/vlc/) para assistir.

Em outros sistemas, rode `node testar-canais.mjs`.

## O que ele cria na pasta `lista`

- `canais.m3u`: um link por canal, separado por categoria, para abrir no VLC.
- `canais.json`: a mesma lista com links reserva, para os aplicativos do Roku e do Android.
- `relatorio.txt`: o resultado de cada link testado e o motivo das falhas.

## Bom saber

- Os links caem com frequência. Rode de novo quando um canal parar de funcionar.
- Se a internet cair durante o teste e nada funcionar, a lista anterior é mantida.
- Os canais por assinatura ficam em `canais-pagos.txt`, fora da lista. Você pode editar esse arquivo.
- O teste confirma que o vídeo chega, mas não confere se a imagem é mesmo do canal.
