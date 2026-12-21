/**
 * El clasificador del portapapeles (vasak-desktop#345): funciones puras del
 * texto, sin montar nada. El criterio es conservador: ante la duda, `text`.
 */
import { describe, expect, test } from 'bun:test';
import { classify, describe as describeEntry, isColor, linkHost, looksLikeCode } from '../src/tools/clipboard-kind';

describe('colores', () => {
	test.each(['#fff', '#FFF', '#ffff', '#ffffff', '#FfAa00', '#ffffffff', '  #abc123  \n'])('«%p» es un color hex', (text) => {
		expect(classify(text)).toBe('color');
	});

	test.each([
		'rgb(255, 0, 0)',
		'rgba(0,0,0,0.5)',
		'hsl(120, 100%, 50%)',
		'hsla(120 100% 50% / 0.3)',
		'RGB( 1 , 2 , 3 )',
	])('«%s» es una función de color', (text) => {
		expect(classify(text)).toBe('color');
	});

	test.each(['#ff', '#fffff', '#fffffff', '#office', '#12345g', '#', 'ff0000'])('«%s» no es un color', (text) => {
		expect(classify(text)).toBe('text');
		expect(isColor(text)).toBe(false);
	});

	test('un hex embebido en prosa no es color', () => {
		expect(classify('el fondo es #ff0000 y listo')).toBe('text');
		expect(classify('#fff #000')).toBe('text');
	});

	test('una función con letras adentro no es color', () => {
		expect(classify('rgb(a, b, c)')).toBe('text');
		expect(classify('translate(10px, 20px)')).toBe('text');
	});

	test.each([
		'rgb(255, 0, 0)',
		'rgba(0,0,0,0.5)',
		'hsl(120, 50%, 50%)',
		'rgb( 1 2 3 )',
		'hsl(0 0% 0% / .3)',
		'hsla(0, 0%, 0%, 0.3)',
	])(
		'«%s» sigue siendo color',
		(text) => {
			expect(isColor(text)).toBe(true);
			expect(classify(text)).toBe('color');
		},
	);

	test.each(['rgb(1)', 'rgb( )', 'rgb()', 'rgb(1, 2 3)', 'hsla(0,0%,0%/.3)', 'rgb(1, 2, 3, 4, 5)', 'rgb(1 / 2 / 3)', 'rgb(1 2 3 4)', 'hsl(1 2% 3% 4)'])(
		'«%s» está mal formado y no es color',
		(text) => {
			expect(isColor(text)).toBe(false);
			expect(classify(text)).toBe('text');
		},
	);

	test('el alfa como cuarto valor sólo vale con comas', () => {
		expect(isColor('rgb(1,2,3,0.5)')).toBe(true);
		expect(isColor('rgb(1 2 3 / 0.5)')).toBe(true);
	});

	test('una entrada patológica de espacios no cuelga el clasificador (ReDoS)', () => {
		const hostile = `rgb(${' '.repeat(200_000)}x`;
		const start = performance.now();
		expect(isColor(hostile)).toBe(false);
		expect(classify(hostile)).toBe('text');
		expect(performance.now() - start).toBeLessThan(1000);
	}, 20_000);

	test('describe pone el color recortado para el swatch', () => {
		expect(describeEntry({ id: 1, text: '  #1a2b3c \n' })).toEqual({ id: 1, text: '  #1a2b3c \n', kind: 'color', color: '#1a2b3c' });
	});
});

describe('enlaces', () => {
	test('una URL http(s) entera es un enlace', () => {
		expect(classify('https://a.b/c?x=1')).toBe('link');
		expect(classify('http://example.com')).toBe('link');
		expect(classify('  https://example.com/ruta  \n')).toBe('link');
	});

	test('el host incluye el puerto', () => {
		expect(linkHost('http://localhost:3000')).toBe('localhost:3000');
		expect(describeEntry({ id: 2, text: 'http://localhost:3000' })).toMatchObject({ kind: 'link', host: 'localhost:3000' });
	});

	test('describe pone el host del enlace', () => {
		expect(describeEntry({ id: 3, text: 'https://a.b/c?x=1' })).toMatchObject({ kind: 'link', host: 'a.b' });
	});

	test.each(['example.com', 'www.example.com', 'archivo.txt', 'ftp://x.org/f', 'mailto:a@b.c', 'http://', 'https://a.b/c d', 'ver https://a.b ahora'])(
		'«%s» no es un enlace',
		(text) => {
			expect(classify(text)).toBe('text');
			expect(linkHost(text)).toBeNull();
		},
	);
});

describe('código', () => {
	test('un bloque JS de varias líneas con llaves e indentación es código', () => {
		const text = ['function suma(a, b) {', '  const total = a + b;', '  return total;', '}'].join('\n');
		expect(classify(text)).toBe('code');
		expect(looksLikeCode(text)).toBe(true);
	});

	test('Python con sangría y palabras clave es código', () => {
		expect(classify('def f(x):\n    return x * 2\n')).toBe('code');
	});

	test('marcado con etiquetas en varias líneas es código', () => {
		expect(classify('<div>\n  <span>hola</span>\n</div>')).toBe('code');
	});

	test('describe no agrega host ni color al código', () => {
		const out = describeEntry({ id: 4, text: 'const a = 1;\nconst b = 2;' });
		expect(out.kind).toBe('code');
		expect(out.host).toBeUndefined();
		expect(out.color).toBeUndefined();
	});

	test('una sola línea nunca es código, aunque tenga signos', () => {
		expect(classify('const a = () => { return 1; };')).toBe('text');
		expect(classify('llamá a foo(); después seguí')).toBe('text');
		expect(looksLikeCode('x = 1;')).toBe(false);
	});

	test('un párrafo de prosa de varias líneas es texto', () => {
		expect(classify('Hola, cómo estás.\nTe escribo por lo de ayer.\nUn abrazo')).toBe('text');
	});

	test('una lista con guiones es texto', () => {
		expect(classify('- leche\n- pan\n- huevos')).toBe('text');
	});

	test('menos de la mitad de las líneas con señales de código es texto', () => {
		const text = ['Estimados:', 'Les cuento que no pasó nada.', 'Ayer hablamos de esto.', '  gracias', 'Saludos', 'Fin del mensaje', 'Hasta luego'].join('\n');
		expect(classify(text)).toBe('text');
	});

	test('las líneas vacías no cuentan', () => {
		expect(classify('const a = 1;\n\n\nconst b = 2;')).toBe('code');
		expect(classify('\n\nconst a = 1;\n\n')).toBe('text');
	});
});

describe('texto y orden', () => {
	test('vacío o sólo espacios es texto', () => {
		expect(classify('')).toBe('text');
		expect(classify('   \n\t ')).toBe('text');
	});

	test('texto plano queda como texto, sin carga extra', () => {
		expect(describeEntry({ id: 5, text: 'hola' })).toEqual({ id: 5, text: 'hola', kind: 'text' });
	});

	test('describe conserva el id y el texto original', () => {
		const out = describeEntry({ id: 9, text: ' https://a.b ' });
		expect(out.id).toBe(9);
		expect(out.text).toBe(' https://a.b ');
	});
});
