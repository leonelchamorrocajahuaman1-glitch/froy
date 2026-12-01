#!/usr/bin/env bash
# Prueba rápida de una tienda Berrywell publicada. No crea pedidos ni cambia datos.
# Uso: bash smoke-test.sh https://tu-dominio
set -uo pipefail
BASE="${1:?Uso: smoke-test.sh https://tu-dominio}"
BASE="${BASE%/}"
fail=0
check() { # nombre, código esperado, método, ruta, [cuerpo]
  local name="$1" want="$2" method="$3" path="$4" body="${5:-}"
  local got
  if [ -n "$body" ]; then
    got=$(curl -s -o /dev/null -w '%{http_code}' -X "$method" -H 'Content-Type: application/json' --data "$body" "$BASE$path")
  else
    got=$(curl -s -o /dev/null -w '%{http_code}' -X "$method" "$BASE$path")
  fi
  if [[ " $want " == *" $got "* ]]; then printf '  OK   %-36s %s\n' "$name" "$got"
  else printf '  FALLA %-35s %s (esperado %s)\n' "$name" "$got" "$want"; fail=1; fi
}

echo "Probando $BASE"
check "Portada"                       "200"     GET  /
check "Catálogo (API)"                "200"     GET  /api/store
check "Panel /admin (pide login)"     "200 302" GET  /admin
check "Login del panel"               "200"     GET  /admin/login
check "API admin protegida"           "401 403" GET  /api/admin/me
check "Pedido inválido es rechazado"  "400 403 422" POST /api/orders '{}'
check "Pedido inexistente"            "404"     GET  /api/orders/BW-NOEXISTE

products=$(curl -s "$BASE/api/store" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{const j=JSON.parse(s);const p=j.products||[];console.log(p.length)}catch{console.log(0)}})' 2>/dev/null || echo 0)
if [ "${products:-0}" -gt 0 ]; then echo "  OK   Productos en el catálogo: $products"; else echo "  FALLA El catálogo no tiene productos"; fail=1; fi

if [[ "$BASE" == https://* ]]; then
  hsts=$(curl -sI "$BASE/" | grep -i '^strict-transport-security' || true)
  [ -n "$hsts" ] && echo "  OK   HTTPS con HSTS" || { echo "  FALLA Falta HSTS"; fail=1; }
  http_code=$(curl -s -o /dev/null -w '%{http_code}' "http://${BASE#https://}/")
  [[ "$http_code" == 301 || "$http_code" == 308 ]] && echo "  OK   HTTP redirige a HTTPS" || { echo "  FALLA HTTP no redirige ($http_code)"; fail=1; }
fi
exit $fail
