(() => {
  'use strict';
  const form = document.getElementById('loginForm');
  const err = document.getElementById('loginErr');
  const btn = document.getElementById('loginBtn');
  form.email.focus();
  form.addEventListener('submit', async ev => {
    ev.preventDefault();
    err.textContent = '';
    const email = form.email.value.trim();
    const password = form.password.value;
    if (!email || !password) { err.textContent = 'Escribe tu correo y tu contraseña.'; return; }
    btn.disabled = true; btn.textContent = 'Ingresando…';
    try {
      const res = await fetch('/api/admin/login', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin',
        body: JSON.stringify({ email, password })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'No se pudo iniciar sesión.');
      location.replace('/admin');
    } catch (e) {
      err.textContent = e.message;
      form.password.select();
    } finally {
      btn.disabled = false; btn.textContent = 'Ingresar';
    }
  });
})();
