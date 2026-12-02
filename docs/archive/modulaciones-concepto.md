# Modulaciones de andamio: archivo conceptual

La página y el motor se retiraron. Este documento conserva únicamente el modelo previo y sus límites para futuras revisiones.

## Dimensiones y selección de módulos

Tramos propios: 0,70; 1,40; 3,00 m. Tramo de proveedor: 2,00 m.
Para largo y ancho se buscan combinaciones sin permutar tramos equivalentes.
Total = suma de tramos, redondeada a una décima; diferencia = total − objetivo.
Con espacio limitado se admiten diferencias ≤ 0; de lo contrario ≥ 0.
La diferencia máxima aceptada era 3 m y el límite de búsqueda era max(objetivo + 3, objetivo × 1,35).
Puntuación = 10 × |diferencia| + 0,2 × cantidad de tramos + 4 × tramos de proveedor; una coincidencia exacta recibía −100 adicional. Menor puntuación era preferida.

## Altura y cantidades

Cuerpos de 2 m = piso(altura / 2). Se agregaba un remate de 1 m si había residuo.
Esta aproximación puede quedar por debajo de una altura fraccionaria; debe revisarse antes de reutilizarla.
Niveles horizontales = 3 × cuerpos de 2 m + 2 si hay remate.
Puntos verticales y apoyos = (tramos de largo + 1) × (tramos de ancho + 1).
Verticales de 2 m = puntos × cuerpos de 2 m; verticales de 1 m = puntos si hay remate.
Horizontales por tramo longitudinal = (tramos de ancho + 1) × niveles horizontales; análogamente para el ancho.
Diagonales por tramo longitudinal = 2 × tramos de ancho × cuerpos de 2 m; análogamente para el ancho.
Bases collar (opcionales) y tornillos niveladores o ruedas: uno por apoyo.
Área de huella = largo total × ancho total, redondeada a una décima.

## Plataformas y limitaciones

Niveles de plataforma predeterminados = max(1, cuerpos de 2 m).
Por cada tramo de 1,40 o 3,00 m: 2 × niveles de plataforma × tramos de ancho.
No había plataforma configurada para 0,70 ni 2,00 m; un ancho con tramos de 2,00 m omitía el cálculo de plataformas.
Escaleras tipo gato = cuerpos de 2 m.
Estas reglas eran estimaciones de cantidades, sin verificación estructural, cargas ni condiciones de montaje.
