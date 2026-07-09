// Test de integración contra el backend real (requiere `npm run dev` corriendo
// en TEST_BASE_URL con la base de datos conectada). SDI-169: el precio y el
// stock de un pedido mayorista no deben depender de lo que envíe el cliente.
import "dotenv/config";
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import pool from "../config/database.js";

const BASE_URL = process.env.TEST_BASE_URL || "http://localhost:3000";
// Huevos Orgánicos Blancos Docena — sembrado en migración 016, precio conocido.
const PRODUCTO_ID = 1;

let adminToken;

before(async () => {
  const res = await fetch(`${BASE_URL}/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      email: "kevinanthonytenoriorojas159@gmail.com",
      password: "password",
    }),
    signal: AbortSignal.timeout(5000),
  }).catch((err) => {
    throw new Error(
      `No se pudo contactar ${BASE_URL}. ¿Está corriendo el backend (npm run dev)? Causa: ${err.message}`
    );
  });
  assert.equal(res.status, 200, "Login de la cuenta admin de prueba falló — revisa que siga sembrada en la BD");
  const body = await res.json();
  adminToken = body.data?.token;
  assert.ok(adminToken, "El login no devolvió un token utilizable");
});

after(async () => {
  await pool.end();
});

test("POST /mayorista/pedidos ignora el precio_unitario enviado por el cliente y usa el precio real de la BD", async () => {
  const [[producto]] = await pool.query("SELECT precio FROM productos WHERE id = ?", [PRODUCTO_ID]);
  const precioReal = parseFloat(producto.precio);

  const res = await fetch(`${BASE_URL}/mayorista/pedidos`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({
      cliente_id: 1,
      items: [{ producto_id: PRODUCTO_ID, cantidad: 1, precio_unitario: 0.01, nombre_producto: "precio manipulado" }],
    }),
    signal: AbortSignal.timeout(5000),
  });

  assert.equal(res.status, 201, `Se esperaba 201, se obtuvo ${res.status}`);
  const body = await res.json();
  const itemGuardado = body.data.items[0];

  assert.equal(
    parseFloat(itemGuardado.precio_unitario),
    precioReal,
    `El precio guardado (${itemGuardado.precio_unitario}) debería ser el real de la BD (${precioReal}), ` +
      `no el que envió el cliente (0.01) — SDI-169.`
  );
  assert.equal(
    parseFloat(body.data.total),
    precioReal,
    "El total del pedido debe calcularse con el precio real de la BD, no con el precio manipulado"
  );
});

test("POST /mayorista/pedidos rechaza una cantidad mayor al stock disponible y no descuenta stock", async () => {
  const [[antes]] = await pool.query("SELECT stock FROM productos WHERE id = ?", [PRODUCTO_ID]);
  const cantidadImposible = antes.stock + 1000;

  const res = await fetch(`${BASE_URL}/mayorista/pedidos`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({
      cliente_id: 1,
      items: [{ producto_id: PRODUCTO_ID, cantidad: cantidadImposible, precio_unitario: 8.5, nombre_producto: "x" }],
    }),
    signal: AbortSignal.timeout(5000),
  });

  assert.equal(
    res.status,
    400,
    `Se esperaba 400 (stock insuficiente), se obtuvo ${res.status} — SDI-169.`
  );

  const [[despues]] = await pool.query("SELECT stock FROM productos WHERE id = ?", [PRODUCTO_ID]);
  assert.equal(
    despues.stock,
    antes.stock,
    "El stock no debe cambiar cuando el pedido se rechaza por falta de stock disponible"
  );
});
