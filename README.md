# Yume en Vercel
1. Sube esta carpeta a GitHub e impórtala en Vercel.
2. Turso ya está configurado en api/index.js. El repositorio debe ser PRIVADO.
3. Opcional: variable HORDE_API_KEY (key gratis de aihorde.net).
4. Deploy.

## API
curl https://TU-PROYECTO.vercel.app/v1/chat/completions \
  -H "Authorization: Bearer yume-TU_KEY" -H "Content-Type: application/json" \
  -d '{"messages":[{"role":"user","content":"Hola"}]}'
