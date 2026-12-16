"""
Fase 1 del ETL Eleventa -> PePOS: limpieza inteligente del catalogo.

Convierte las descripciones libres de Eleventa ("COCA COLA 600ML", "Boing Fresa 250ml",
"SABRITAS PAPAS SAL 45G") en la estructura de dos niveles de PePOS:

    productos_familia (marca + nombre base + departamento + tipo de venta)
        -> productos (variante: presentacion estructurada + sabor, precios, existencia)

Reglas (todas deterministas, sin servicios externos):
  * Departamentos y proveedores: se deduplican sin distinguir mayusculas, acentos ni espacios
    y con un mapa de erratas conocidas ("tigere" -> "Tigre", "PEÑAFIEL"/"penafiel" -> "Peñafiel").
  * Marca: diccionario de marcas de abarrotes en Mexico con sus alias y erratas. Las sub-marcas
    (Gansito, Pingüinos, Zucaritas...) conservan su nombre y toman la marca del fabricante.
    Si la descripcion no trae marca y el departamento es una marca ("BIMBO", "LALA"), se usa esa.
  * Presentacion: cantidad + unidad canonica (g, kg, ml, L, pza, paq, sobre, lata, botella, rollo),
    con el mismo texto canonico que src/utils/presentacion.ts ("600 ml", "1.5 L").
  * Sabor / variante: sabores y variantes conocidos (Mango, Flamin hot, Entera, Retornable...).
  * Nombre base: lo que queda, en Sentence case, con acentos restituidos en palabras comunes.
  * Familias: se agrupan variantes con la misma marca, nombre base, tipo de venta y control de
    inventario. Si dos articulos chocan en (presentacion, sabor) dentro de una familia no se
    fusionan: el segundo va a su propia familia y se reporta como posible duplicado.
  * El codigo de barras original se conserva intacto (solo se quitan espacios en los extremos).

Correcciones manuales: si existe etl/correcciones_catalogo.json con la forma
    {"<codigo>": {"marca": "...", "familia": "...", "presentacion": "600 ml", "sabor": "..."}}
esos campos sustituyen a los inferidos (una cadena vacia significa "sin valor").

Uso directo (regenera etl/catalogo_normalizado.json desde etl/catalogo_eleventa.json):
    python etl/normalizar_catalogo.py [--entrada etl/catalogo_eleventa.json] [--salida etl/catalogo_normalizado.json]
etl/migrar_eleventa.py importa este modulo y normaliza los datos vivos del respaldo de Firebird.
"""
from __future__ import annotations

import argparse
import collections
import json
import os
import re
import sys
import unicodedata
from datetime import datetime

# ---------------------------------------------------------------------------
# Utilidades de texto
# ---------------------------------------------------------------------------


def sin_acentos(texto: str) -> str:
    return unicodedata.normalize("NFD", texto).encode("ascii", "ignore").decode("ascii")


def clave(texto: str | None) -> str:
    """Clave de comparacion: minusculas, sin acentos y solo letras/digitos separados por un espacio."""
    if not texto:
        return ""
    t = sin_acentos(texto).lower()
    t = re.sub(r"[^a-z0-9]+", " ", t)
    return re.sub(r"\s+", " ", t).strip()


def limpiar_espacios(texto: str | None) -> str:
    return re.sub(r"\s+", " ", (texto or "").replace(" ", " ")).strip()


# Palabras con acento que Eleventa suele guardar sin el (clave sin acento -> forma correcta)
ACENTOS = {
    "limon": "limón", "jamon": "jamón", "azucar": "azúcar", "jabon": "jabón", "platano": "plátano",
    "cafe": "café", "te": "té", "pina": "piña", "melon": "melón", "sandia": "sandía", "atun": "atún",
    "chicharron": "chicharrón", "chicharos": "chícharos", "jalapeno": "jalapeño", "jalapenos": "jalapeños",
    "pinguinos": "pingüinos", "algodon": "algodón", "pure": "puré", "champu": "champú", "liquido": "líquido",
    "maiz": "maíz", "plastico": "plástico", "plasticos": "plásticos", "metalico": "metálico",
    "ecologica": "ecológica", "ecologico": "ecológico", "clasico": "clásico", "clasica": "clásica",
    "pediatrico": "pediátrico", "extension": "extensión", "almibar": "almíbar", "bano": "baño",
    "panal": "pañal", "panales": "pañales", "mazapan": "mazapán", "camaron": "camarón",
    "champinon": "champiñón", "champinones": "champiñones", "frances": "francés", "acido": "ácido",
    "electrico": "eléctrico", "cajon": "cajón", "carbon": "carbón", "salmon": "salmón",
    "galon": "galón", "raton": "ratón", "corazon": "corazón", "jamaica": "jamaica", "nino": "niño",
    "ninos": "niños", "nina": "niña", "rapido": "rápido", "rapida": "rápida", "unico": "único",
    "organico": "orgánico", "higienico": "higiénico", "higienica": "higiénica", "pequeno": "pequeño",
    "pequena": "pequeña", "rinon": "riñón", "anejo": "añejo", "pasion": "pasión", "limpieza": "limpieza",
    "lapiz": "lápiz", "pegamento": "pegamento", "cereal": "cereal", "ajonjoli": "ajonjolí",
    "canamo": "cáñamo", "consome": "consomé", "pate": "paté", "gelatina": "gelatina",
    "petalo": "pétalo", "durazno": "durazno", "aguacate": "aguacate", "cana": "caña", "ano": "año",
    "panaderia": "panadería", "dulceria": "dulcería", "papeleria": "papelería", "ferreteria": "ferretería",
    "jarceria": "jarcería", "perfumeria": "perfumería", "cremeria": "cremería", "pescaderia": "pescadería",
    "paleteria": "paletería", "pasteleria": "pastelería", "cafeteria": "cafetería", "tecnologia": "tecnología",
    "energeticos": "energéticos", "energetico": "energético", "energetica": "energética",
    "frias": "frías", "frio": "frío", "fria": "fría", "farmacia": "farmacia", "lacteos": "lácteos",
    "salchichon": "salchichón", "tamarindo": "tamarindo", "chipotle": "chipotle", "mexico": "méxico",
    "caracter": "carácter", "aluminio": "aluminio", "oxido": "óxido", "biberon": "biberón",
    "sueter": "suéter", "telefono": "teléfono", "facil": "fácil", "tipico": "típico", "tipica": "típica",
    "termico": "térmico", "termica": "térmica", "isotonica": "isotónica", "proteina": "proteína",
    "vitaminico": "vitamínico", "citrico": "cítrico", "citricos": "cítricos", "balsamo": "bálsamo",
    "alcoholica": "alcohólica", "melocoton": "melocotón", "jengibre": "jengibre", "cascara": "cáscara",
}

# Siglas o palabras que se conservan en MAYUSCULAS
SIGLAS = {"bbq", "aaa", "aa", "xl", "xxl", "xxxl", "ii", "iii", "iv", "cj", "mc", "uht", "led", "usb",
          "abc", "dc", "tv", "pg", "xx", "vip", "ph", "spf", "iva", "pz", "ml"}

# Conectores que no deben quedar al inicio o al final de un nombre
CONECTORES = {"de", "con", "y", "en", "a", "para", "sabor", "sab", "del", "la", "el", "los", "las", "c", "s", "x", "-", "/"}

# Palabras que siempre van en minusculas dentro de un nombre (salvo al inicio)
MINUSCULAS = {"de", "del", "con", "y", "en", "a", "para", "la", "el", "los", "las", "sin", "al", "o", "e", "por"}


def palabra_bonita(original: str, es_primera: bool) -> str:
    """Una palabra en Sentence case: siglas en mayusculas, acentos restituidos, conectores en minusculas."""
    k = clave(original).replace(" ", "")
    base = original
    if k in SIGLAS and len(original) <= 4:
        return original.upper()
    if k in ACENTOS and sin_acentos(original).lower() == k:
        base = ACENTOS[k]
    else:
        base = original.lower()
    # Palabras con digitos y letras ("xl3", "7up") se dejan en minusculas salvo siglas
    if es_primera:
        return base[:1].upper() + base[1:]
    return base


def sentence_case(texto: str) -> str:
    palabras = limpiar_espacios(texto).split(" ")
    salida = []
    for i, p in enumerate(palabras):
        if not p:
            continue
        salida.append(palabra_bonita(p, i == 0))
    return " ".join(salida)


# ---------------------------------------------------------------------------
# Diccionarios de dominio
# ---------------------------------------------------------------------------

# Marca canonica -> (alias, familia por defecto cuando la descripcion solo trae la marca)
# Los alias son claves (sin acentos, minusculas); los de varias palabras se buscan como secuencia.
MARCAS: dict[str, tuple[list[str], str | None]] = {
    # Refrescos, aguas y jugos
    "Coca-Cola": (["coca cola", "cocacola", "coca"], "Refresco"),
    "Pepsi": (["pepsi"], "Refresco"),
    "Fanta": (["fanta"], "Refresco"),
    "Sprite": (["sprite"], "Refresco"),
    "Fresca": (["fresca"], "Refresco"),
    "Mundet": (["mundet", "sidral mundet"], "Refresco"),
    "Sidral Aga": (["sidral aga"], "Refresco"),
    "Jarritos": (["jarritos", "jarrito"], "Refresco"),
    "Red Cola": (["red cola"], "Refresco"),
    "Manzanita Sol": (["manzanita sol", "manzanita"], "Refresco"),
    "Squirt": (["squirt"], "Refresco"),
    "7 Up": (["7up", "7 up", "seven up"], "Refresco"),
    "Mirinda": (["mirinda"], "Refresco"),
    "Big Cola": (["big cola"], "Refresco"),
    "Joya": (["joya"], "Refresco"),
    "Peñafiel": (["penafiel"], "Agua mineral"),
    "Topo Chico": (["topo chico", "topochico"], "Agua mineral"),
    "Ciel": (["ciel"], "Agua"),
    "Bonafont": (["bonafont"], "Agua"),
    "Epura": (["epura", "e pura"], "Agua"),
    "Santorini": (["santorini"], "Agua"),
    "Del Valle": (["del valle"], "Jugo"),
    "Boing": (["boing"], "Jugo"),
    "Jumex": (["jumex"], "Jugo"),
    "Valle Frut": (["valle frut"], "Bebida"),
    "Pulpy": (["pulpy"], "Bebida"),
    "Arizona": (["arizona"], "Té"),
    "Fuze Tea": (["fuze tea", "fuze"], "Té"),
    "Lipton": (["lipton"], "Té"),
    "Gatorade": (["gatorade"], "Bebida isotónica"),
    "Powerade": (["powerade"], "Bebida isotónica"),
    "Electrolit": (["electrolit"], "Suero oral"),
    "Suerox": (["suerox"], "Suero oral"),
    "Pedialyte": (["pedialyte"], "Suero oral"),
    "Vive 100": (["vive 100", "vive100"], "Bebida energética"),
    "Monster": (["monster"], "Bebida energética"),
    "Red Bull": (["red bull", "redbull"], "Bebida energética"),
    "Amper": (["amper"], "Bebida energética"),
    "Boost": (["boost"], "Bebida energética"),
    "Volt": (["volt"], "Bebida energética"),
    "Tang": (["tang"], "Bebida en polvo"),
    "Zuko": (["zuko"], "Bebida en polvo"),
    "Clight": (["clight"], "Bebida en polvo"),
    "Kool-Aid": (["kool aid", "koolaid"], "Bebida en polvo"),
    "Clamato": (["clamato"], "Coctel de tomate"),
    "Kosako": (["kosako"], "Bebida preparada"),
    "Mike's": (["mikes", "mike s"], "Bebida preparada"),
    "Bonyur": (["bonyur"], "Yogurt bebible"),
    # Cervezas, vinos y licores
    "Modelo": (["modelo"], "Cerveza"),
    "Corona": (["corona"], "Cerveza"),
    "Tecate": (["tecate"], "Cerveza"),
    "Indio": (["indio"], "Cerveza"),
    "Dos Equis": (["xx", "dos equis"], "Cerveza"),
    "Victoria": (["victoria"], "Cerveza"),
    "Carta Blanca": (["carta blanca"], "Cerveza"),
    "Heineken": (["heineken"], "Cerveza"),
    "Miller": (["miller"], "Cerveza"),
    "Bud Light": (["bud light"], "Cerveza"),
    "Budweiser": (["budweiser"], "Cerveza"),
    "Michelob Ultra": (["michelob ultra", "michelob"], "Cerveza"),
    "Pacífico": (["pacifico"], "Cerveza"),
    "Bohemia": (["bohemia"], "Cerveza"),
    "Estrella": (["estrella jalisco"], "Cerveza"),
    "José Cuervo": (["jose cuervo", "cuervo"], "Tequila"),
    "1800": (["1800"], "Tequila"),
    "Don Julio": (["don julio", "don julio70"], "Tequila"),
    "Bacardí": (["bacardi", "bacardy"], "Ron"),
    "Don Pedro": (["don pedro"], "Brandy"),
    "Presidente": (["presidente"], "Brandy"),
    "Torres": (["torres"], "Brandy"),
    "Jack Daniel's": (["jack daniels", "jack daniel s"], "Whisky"),
    "Buchanan's": (["buchanans", "buchanan s"], "Whisky"),
    "Smirnoff": (["smirnoff"], "Vodka"),
    "Viña Real": (["vina real"], "Bebida preparada"),
    # Lacteos
    "Lala": (["lala"], "Leche"),
    "Alpura": (["alpura"], "Yogurt bebible"),
    "Santa Clara": (["santa clara"], "Leche"),
    "Yoplait": (["yoplait"], "Yogurt"),
    "Danone": (["danone"], "Yogurt"),
    "Oikos": (["oikos"], "Yogurt griego"),
    "Activia": (["activia"], "Yogurt"),
    "Danonino": (["danonino"], "Yogurt"),
    "Danup": (["danup", "dan up"], "Yogurt bebible"),
    "Danette": (["danette", "danete"], "Postre"),
    "Nestlé": (["nestle"], None),
    "Carnation": (["carnation"], "Leche evaporada"),
    "La Lechera": (["la lechera", "lechera"], "Leche condensada"),
    "Nido": (["nido"], "Leche en polvo"),
    "Svelty": (["svelty"], "Leche en polvo"),
    "Nesquik": (["nesquik"], "Chocolate en polvo"),
    "Chocomilk": (["chocomilk", "choco milk"], "Chocolate en polvo"),
    "Philadelphia": (["philadelphia"], "Queso crema"),
    "Fud": (["fud"], None),
    "San Rafael": (["san rafael"], None),
    "Zwan": (["zwan"], None),
    "Chimex": (["chimex"], None),
    "Bafar": (["bafar"], None),
    "Sabori": (["sabori"], None),
    "Members Mark": (["members mark", "member s mark"], None),
    "Great Value": (["great value", "gv"], None),
    "Equate": (["equate"], None),
    "Gerber": (["gerber"], "Papilla"),
    "Holanda": (["holanda"], "Helado"),
    "Bonice": (["bonice"], "Hielito"),
    "Nutrileche": (["nutri leche", "nutrileche"], "Leche"),
    # Botanas
    "Sabritas": (["sabritas", "sabrita"], "Papas"),
    "Doritos": (["doritos"], "Totopos"),
    "Cheetos": (["cheetos", "chetos"], "Botana de maíz"),
    "Ruffles": (["ruffles"], "Papas"),
    "Tostitos": (["tostitos"], "Totopos"),
    "Fritos": (["fritos"], "Botana de maíz"),
    "Rancheritos": (["rancheritos"], "Botana de maíz"),
    "Crujitos": (["crujitos"], "Botana de maíz"),
    "Sabritones": (["sabritones"], "Botana de trigo"),
    "Churrumais": (["churrumais", "churrumaiz"], "Botana de maíz"),
    "Paketaxo": (["paketaxo"], "Botana surtida"),
    "Poffets": (["poffets"], "Botana de maíz"),
    "Lay's": (["lays", "lay s"], "Papas"),
    "Barcel": (["barcel"], "Botana"),
    "Takis": (["takis"], "Botana"),
    "Runners": (["runners"], "Botana"),
    "Pringles": (["pringles"], "Papas"),
    "Sol": (["sol"], "Papas"),
    "Bokados": (["bokados", "boka", "bocados"], "Botana"),
    "Encanto": (["encanto"], "Botana"),
    "Leo": (["botanas leo"], "Botana"),
    "Totis": (["totis"], "Botana"),
    "Charras": (["charras"], "Tostadas"),
    "Kacang": (["kacang"], "Cacahuates"),
    "Mafer": (["mafer"], "Cacahuates"),
    "Act II": (["act ii", "act 2"], "Palomitas"),
    "Pop Secret": (["pop secret"], "Palomitas"),
    "Hot Nuts": (["hot nuts"], "Cacahuates"),
    "Valentones": (["valentones"], "Botana"),
    "Big Mix": (["big mix"], "Botana surtida"),
    "Golden Nuts": (["golden nuts"], "Cacahuates"),
    "Papirringas": (["papirringas"], "Botana"),
    "Topitos": (["topitos"], "Botana"),
    "Rugileo": (["rugileo"], "Botana"),
    "Ke Chidos": (["ke chidos"], "Botana"),
    "Tía Rosa": (["tia rosa"], None),
    # Pan, galletas y pastelitos
    "Bimbo": (["bimbo"], "Pan"),
    "Marinela": (["marinela"], None),
    "Wonder": (["wonder"], "Pan"),
    "Gamesa": (["gamesa"], "Galletas"),
    "Cuétara": (["cuetara"], "Galletas"),
    "Mac'Ma": (["macma", "mac ma"], "Galletas"),
    "Lara": (["lara"], "Galletas"),
    "Dondé": (["donde"], "Galletas"),
    "Oreo": (["oreo"], "Galletas"),
    "Pancrema": (["pancrema"], "Galletas"),
    "Nabisco": (["nabisco"], "Galletas"),
    "Ritz": (["ritz"], "Galletas"),
    "Kellogg's": (["kelloggs", "kellogg s", "kellogg"], "Cereal"),
    "Nestlé Cereales": (["nesquik cereal"], "Cereal"),
    "Quaker": (["quaker"], "Avena"),
    # Dulces, chocolates y chicles
    "Ricolino": (["ricolino"], "Dulces"),
    "Kinder": (["kinder"], "Chocolate"),
    "Ferrero": (["ferrero rocher", "ferrero"], "Chocolate"),
    "Nutella": (["nutella"], "Crema de avellana"),
    "Hershey's": (["hersheys", "hershey s", "hershey"], "Chocolate"),
    "Snickers": (["snickers"], "Chocolate"),
    "Milky Way": (["milky way", "milkyway"], "Chocolate"),
    "M&M's": (["msms", "m ms", "m m s", "m m"], "Chocolate"),
    "Twix": (["twix"], "Chocolate"),
    "Carlos V": (["carlos v", "carlos 5"], "Chocolate"),
    "Turín": (["turin"], "Chocolate"),
    "Abuelita": (["abuelita"], "Chocolate de mesa"),
    "Ibarra": (["ibarra"], "Chocolate de mesa"),
    "De la Rosa": (["de la rosa", "delarosa"], "Dulces"),
    "Pulparindo": (["pulparindo"], "Dulce de tamarindo"),
    "Lucas": (["baby lucas", "lucas"], "Dulces"),
    "Heinz": (["heinz"], None),
    "Advil": (["advil"], "Analgésico"),
    "Aspirina": (["aspirina"], "Analgésico"),
    "Mejoral": (["mejoral"], "Analgésico"),
    "Agrifen": (["agrifen"], "Antigripal"),
    "Mentos": (["mentos"], "Pastillas"),
    "Buldak": (["buldak"], "Sopa instantánea"),
    "Iberia": (["iberia"], None),
    "Ades": (["ades"], "Bebida de soya"),
    "Bref": (["bref"], "Limpiador"),
    "Diurex": (["diurex"], "Cinta adhesiva"),
    "Kola Loka": (["kola loka"], "Pegamento"),
    "Oral-B": (["oral b"], None),
    "XL-3": (["xl3", "xl 3"], "Antigripal"),
    "Sico": (["sico"], "Condones"),
    "Secret": (["secret"], "Desodorante"),
    "Tepeyac": (["tepeyac"], None),
    "San Lucas": (["san lucas"], None),
    "Olé": (["ole"], None),
    "Bianchi": (["bianchi"], None),
    "Felix": (["felix"], "Alimento para gato"),
    "Lubriquen": (["lubriquen"], "Lubricante"),
    "Predator": (["predator"], "Bebida energética"),
    "Alzar": (["alzar"], "Café"),
    "Winis": (["winis"], "Salchichas"),
    "Fruti Mich": (["fruti mich"], None),
    "Splenda": (["splenda"], "Endulzante"),
    "Mr. Músculo": (["mr musculo"], "Limpiador"),
    "Fructis": (["fructis"], "Shampoo"),
    "Venus": (["venus"], "Rastrillo"),
    "Skwinkles": (["skwinkles"], "Dulces"),
    "Bubbaloo": (["bubbaloo"], "Chicle"),
    "Trident": (["trident"], "Chicle"),
    "Orbit": (["orbit"], "Chicle"),
    "Halls": (["halls"], "Pastillas"),
    "Tic Tac": (["tic tac", "tictac"], "Pastillas"),
    "Clorets": (["clorets"], "Chicle"),
    "Hubba Bubba": (["hubba bubba"], "Chicle"),
    "Larín": (["larin"], "Dulces"),
    "Vero": (["vero"], "Dulces"),
    "Sonric's": (["sonrics", "sonric s"], "Dulces"),
    "Canel's": (["canels", "canel s"], "Chicle"),
    "Lucky Gummys": (["lucky gummys", "lucky gummy"], "Gomitas"),
    "Panditas": (["panditas"], "Gomitas"),
    "Bubulubu": (["bubulubu"], "Chocolate"),
    "Tutsi Pop": (["tutsi pop", "tutsipop"], "Paleta"),
    "Mazapán De la Rosa": (["mazapan de la rosa"], "Mazapán"),
    "Montes": (["montes"], "Dulces"),
    "Nucita": (["nucita"], "Dulce"),
    "Kranky": (["kranky"], "Chocolate"),
    # Abarrotes
    "Knorr": (["knorr"], "Consomé"),
    "Maggi": (["maggi"], "Consomé"),
    "La Costeña": (["la costena", "lacostena", "costena"], None),
    "Herdez": (["herdez"], None),
    "Del Monte": (["del monte"], None),
    "Clemente Jacques": (["clemente jacques", "cj"], None),
    "McCormick": (["mccormick", "mc cormick", "maccormik", "mccormik", "mc"], None),
    "San Marcos": (["san marcos", "sn marcos"], None),
    "La Sierra": (["la sierra"], "Frijoles"),
    "Isadora": (["isadora"], "Frijoles"),
    "Doña María": (["dona maria"], "Mole"),
    "Valentina": (["valentina"], "Salsa picante"),
    "Tajín": (["tajin"], "Chile en polvo"),
    "Maruchan": (["maruchan"], "Sopa instantánea"),
    "Nissin": (["nissin"], "Sopa instantánea"),
    "La Moderna": (["la moderna", "moderna", "lm"], "Pasta"),
    "Barilla": (["barilla"], "Pasta"),
    "Nescafé": (["nescafe"], "Café"),
    "Legal": (["cafe legal"], "Café"),
    "Gardello": (["gardello"], "Café"),
    "Maizena": (["maizena"], "Atole"),
    "Tres Estrellas": (["tres estrellas", "3 estrellas"], None),
    "Verde Valle": (["verde valle"], None),
    "Mazola": (["mazola"], "Aceite"),
    "Capullo": (["capullo"], "Aceite"),
    "Nutrioli": (["nutrioli"], "Aceite"),
    "1-2-3": (["unodostres"], "Aceite"),
    "Barrilito": (["barrilito"], "Vinagre"),
    "Jell-O": (["jello", "jell o"], "Gelatina"),
    "Pronto": (["pronto"], None),
    "D'Gari": (["dgari", "d gari"], "Gelatina"),
    "Sabormex": (["sabormex"], None),
    "Embasa": (["embasa", "embada"], None),
    "Carnation Clavel": (["clavel"], "Leche evaporada"),
    "Tuny": (["tuny"], "Atún"),
    "Dolores": (["dolores"], "Atún"),
    "Herdez Atún": (["atun herdez"], "Atún"),
    "Hormel": (["hormel"], None),
    "Kraft": (["kraft"], None),
    "Hellmann's": (["hellmanns", "hellmann s"], "Mayonesa"),
    "Morelia": (["morelia"], "Chocolate"),
    "San Blas": (["san blas"], "Harina"),
    "Selecta": (["selecta"], "Harina"),
    "Maseca": (["maseca"], "Harina de maíz"),
    "Rocío": (["rocio", "rociio"], "Mole"),
    # Limpieza e higiene
    "Colgate": (["colgate"], "Pasta dental"),
    "Palmolive": (["palmolive"], None),
    "Fabuloso": (["fabuloso"], "Limpiador"),
    "Suavitel": (["suavitel"], "Suavizante"),
    "Axion": (["axion"], "Lavatrastes"),
    "Ajax": (["ajax"], "Limpiador"),
    "Pinol": (["pinol"], "Limpiador"),
    "Cloralex": (["cloralex"], "Blanqueador"),
    "Clorox": (["clorox"], "Blanqueador"),
    "Downy": (["downy"], "Suavizante"),
    "Ariel": (["ariel"], "Detergente"),
    "Ace": (["ace"], "Detergente"),
    "Ensueño": (["ensueno"], "Suavizante"),
    "Vanish": (["vanish"], "Quitamanchas"),
    "Salvo": (["salvo"], "Lavatrastes"),
    "Zote": (["zote"], "Jabón de lavandería"),
    "Roma": (["roma"], "Detergente"),
    "Foca": (["foca"], "Detergente"),
    "Blanca Nieves": (["blanca nieves"], "Detergente"),
    "Más Color": (["mas color", "mascolor"], "Detergente"),
    "Carisma": (["carisma"], "Detergente"),
    "Poett": (["poett"], "Limpiador"),
    "Harpic": (["harpic"], "Limpiador de baño"),
    "Raid": (["raid"], "Insecticida"),
    "Baygon": (["baygon"], "Insecticida"),
    "Glade": (["glade"], "Aromatizante"),
    "Pantene": (["pantene"], "Shampoo"),
    "Head & Shoulders": (["head shoulders", "head and shoulders", "head & shoulders"], "Shampoo"),
    "Caprice": (["caprice"], "Shampoo"),
    "Savile": (["savile"], "Shampoo"),
    "Sedal": (["sedal"], "Shampoo"),
    "Dove": (["dove"], None),
    "Rexona": (["rexona"], "Desodorante"),
    "Axe": (["axe"], "Desodorante"),
    "Old Spice": (["old spice"], "Desodorante"),
    "Zest": (["zest"], "Jabón de tocador"),
    "Escudo": (["escudo"], "Jabón de tocador"),
    "Saba": (["saba"], "Toallas femeninas"),
    "Naturella": (["naturella"], "Toallas femeninas"),
    "Kotex": (["kotex"], "Toallas femeninas"),
    "Always": (["always"], "Toallas femeninas"),
    "Huggies": (["huggies"], "Pañales"),
    "Kleen Bebé": (["kleen bebe"], "Pañales"),
    "Kleenex": (["kleenex"], "Pañuelos"),
    "Pétalo": (["petalo"], "Papel higiénico"),
    "Regio": (["regio"], "Papel higiénico"),
    "Vogue": (["vogue"], "Servilletas"),
    "Scott": (["scott"], "Papel higiénico"),
    "Gillette": (["gillette"], "Rastrillo"),
    "Bic": (["bic"], None),
    "Listerine": (["listerine"], "Enjuague bucal"),
    "Vick": (["vick", "vicks"], None),
    "Blumen": (["blumen"], "Jabón líquido"),
    "Ponds": (["ponds", "pond s"], "Crema facial"),
    "Nivea": (["nivea"], "Crema"),
    "Lysol": (["lysol"], "Desinfectante"),
    "Scotch-Brite": (["scotch brite"], "Fibra"),
    "Eveready": (["eveready"], "Pilas"),
    "Duracell": (["duracell"], "Pilas"),
    "Energizer": (["energizer"], "Pilas"),
    "Reyma": (["reyma"], "Vasos desechables"),
    "Jaguar": (["jaguar"], None),
    "Briosa": (["briosa"], "Fibra"),
    # Mascotas
    "Pedigree": (["pedigree", "pedegree"], "Alimento para perro"),
    "Whiskas": (["whiskas"], "Alimento para gato"),
    "Dog Chow": (["dog chow"], "Alimento para perro"),
    "Cat Chow": (["cat chow"], "Alimento para gato"),
    "Ganador": (["ganador"], "Alimento para perro"),
    "Pal Perro": (["pal perro"], "Alimento para perro"),
    "Purina": (["purina"], None),
    # Cigarros
    "Marlboro": (["marlboro"], "Cigarros"),
    "Pall Mall": (["pall mall"], "Cigarros"),
    "Camel": (["camel"], "Cigarros"),
    "Lucky Strike": (["lucky strike"], "Cigarros"),
    "Montana": (["montana"], "Cigarros"),
    "Benson & Hedges": (["benson hedges", "benson"], "Cigarros"),
    "Delicados": (["delicados"], "Cigarros"),
    "Faros": (["faros", "faritos"], "Cigarros"),
    # Medicamentos de mostrador
    "Aliviax": (["aliviax", "alliviax"], "Analgésico"),
    "Tabcin": (["tabcin"], "Antigripal"),
    "Sal de Uvas Picot": (["sal de uvas picot", "picot"], "Antiácido"),
    "Alka-Seltzer": (["alka seltzer", "alkaseltzer"], "Antiácido"),
    "Pepto-Bismol": (["pepto bismol", "pepto"], "Antiácido"),
    "Mejoralito": (["mejoralito"], "Analgésico"),
    "Vitacilina": (["vitacilina"], "Pomada"),
}

# Sub-marcas: el nombre se conserva como nombre base y la marca es la del fabricante
SUBMARCAS: dict[str, str] = {
    # Marinela
    "gansito": "Marinela", "pinguinos": "Marinela", "submarinos": "Marinela", "triki trakes": "Marinela",
    "suavicremas": "Marinela", "barritas": "Marinela", "principe": "Marinela", "chocoroles": "Marinela",
    "canelitas": "Marinela", "sponch": "Marinela", "napolitano": "Marinela", "rocko": "Marinela",
    "pastisetas": "Marinela", "lors": "Marinela", "polvorones": "Marinela", "mini mantecadas": "Marinela",
    # Bimbo
    "bimbollos": "Bimbo", "mantecadas": "Bimbo", "panque": "Bimbo", "roles": "Bimbo", "nito": "Bimbo",
    "medias noches": "Bimbo", "tortillinas": "Tía Rosa", "conchas": "Bimbo", "panquecito": "Bimbo",
    # Gamesa
    "marias": "Gamesa", "emperador": "Gamesa", "chokis": "Gamesa", "crackets": "Gamesa",
    "florentinas": "Gamesa", "arcoiris": "Gamesa", "saladitas": "Gamesa", "cremas de nieve": "Gamesa",
    "mamut": "Gamesa", "hawaianas": "Gamesa", "populares": "Gamesa", "surtido rico": "Gamesa",
    "triki": "Marinela",
    # Kellogg's
    "zucaritas": "Kellogg's", "choco krispis": "Kellogg's", "corn flakes": "Kellogg's",
    "froot loops": "Kellogg's", "special k": "Kellogg's", "all bran": "Kellogg's", "corn pops": "Kellogg's",
    # Ricolino
    "duvalin": "Ricolino", "kranky": "Ricolino", "pop karameladas": "Barcel", "karameladas": "Barcel",
    # Barcel
    "chips": "Barcel", "toreadas": "Barcel", "wapas": "Barcel",
    # Nestle
    "galactea": "Nestlé", "crunch": "Nestlé", "carlos v": "Nestlé",
    # Danone
    "dan mix": "Danone",
    # Lala
    "yomi": "Lala", "bio 4": "Lala",
    # Mondelez
    "canastita": "Ricolino",
}

# Sabores y variantes (clave -> forma canonica). Las de varias palabras se buscan primero.
SABORES: dict[str, str] = {
    "pina coco": "Piña coco", "fresa menta": "Fresa menta", "frutos rojos": "Frutos rojos",
    "mora azul": "Mora azul", "chile limon": "Chile limón", "chile y limon": "Chile y limón",
    "sal y limon": "Sal y limón", "limon y sal": "Limón y sal", "flamin hot": "Flamin hot",
    "pavo y pollo": "Pavo y pollo", "atun y salmon": "Atún y salmón", "carne y pollo": "Carne y pollo",
    "res y pollo": "Res y pollo", "pollo y res": "Pollo y res", "miel limon": "Miel limón", "flaming hot": "Flamin hot",
    "falmin hot": "Flamin hot", "queso y chile": "Queso y chile", "queso chile": "Queso chile",
    "salsa roja": "Salsa roja", "salsa verde": "Salsa verde", "sin azucar": "Sin azúcar",
    "cero azucar": "Cero azúcar", "frutas tropicales": "Frutas tropicales", "fruta tropical": "Fruta tropical",
    "naranja mandarina": "Naranja mandarina", "limon verde": "Limón verde", "cookies and cream": "Cookies and cream",
    "cookies cream": "Cookies and cream", "crema y especias": "Crema y especias", "jalapeno": "Jalapeño",
    "mango chile": "Mango chile", "fresa kiwi": "Fresa kiwi", "pina colada": "Piña colada",
    "uva verde": "Uva verde", "manzana verde": "Manzana verde", "chocolate blanco": "Chocolate blanco",
    "fresa platano": "Fresa plátano", "fresas con crema": "Fresas con crema", "light": "Light",
    "fresa": "Fresa", "mango": "Mango", "manzana": "Manzana", "durazno": "Durazno", "pina": "Piña",
    "uva": "Uva", "guayaba": "Guayaba", "naranja": "Naranja", "naranjada": "Naranjada",
    "limonada": "Limonada", "limon": "Limón", "tamarindo": "Tamarindo", "jamaica": "Jamaica",
    "sandia": "Sandía", "melon": "Melón", "kiwi": "Kiwi", "coco": "Coco", "cereza": "Cereza",
    "frambuesa": "Frambuesa", "zarzamora": "Zarzamora", "mora": "Mora", "moras": "Moras",
    "blueberry": "Blueberry", "chocolate": "Chocolate", "vainilla": "Vainilla", "cajeta": "Cajeta",
    "nuez": "Nuez", "avellana": "Avellana", "canela": "Canela", "menta": "Menta",
    "hierbabuena": "Hierbabuena", "hiervabuena": "Hierbabuena", "chamoy": "Chamoy", "mandarina": "Mandarina",
    "toronja": "Toronja", "lima": "Lima", "pera": "Pera", "platano": "Plátano", "nectar": "Néctar",
    "queso": "Queso", "fuego": "Fuego", "adobadas": "Adobadas", "adobada": "Adobada", "sal": "Sal",
    "original": "Original", "natural": "Natural", "clasico": "Clásico", "clasica": "Clásica",
    "habanero": "Habanero", "chipotle": "Chipotle", "bbq": "BBQ", "pollo": "Pollo", "res": "Res",
    "camaron": "Camarón", "picante": "Picante", "enchilado": "Enchilado", "enchiladas": "Enchiladas",
    "cappuccino": "Cappuccino", "capuccino": "Cappuccino", "moka": "Moka", "mocha": "Moka",
    "neutro": "Neutro", "lavanda": "Lavanda", "primavera": "Primavera", "floral": "Floral",
    "pepino": "Pepino", "aloe": "Aloe", "manzanilla": "Manzanilla", "jengibre": "Jengibre",
    "rompope": "Rompope", "fresco": "Fresco", "intenso": "Intenso", "suave": "Suave",
    "pavo": "Pavo", "salmon": "Salmón", "atun": "Atún", "pescado": "Pescado", "carne": "Carne",
    "higado": "Hígado", "cordero": "Cordero", "eucalipto": "Eucalipto", "miel": "Miel",
    "cherry": "Cherry", "grosella": "Grosella", "mamey": "Mamey", "horchata": "Horchata",
    "tutti frutti": "Tutti frutti", "tuti fruti": "Tutti frutti", "frutas": "Frutas", "uva roja": "Uva roja",
    "chocolate amargo": "Chocolate amargo", "almendra": "Almendra", "cacahuate": "Cacahuate",
    "jalapenos": "Jalapeños", "salsa negra": "Salsa negra", "limon pimienta": "Limón pimienta",
}

# Variantes que no son sabor pero distinguen al articulo (tipo de leche, envase, color...)
VARIANTES: dict[str, str] = {
    "entera": "Entera", "deslactosada": "Deslactosada", "semidescremada": "Semidescremada",
    "descremada": "Descremada", "light": "Light", "zero": "Zero", "diet": "Diet",
    "retornable": "Retornable", "ret": "Retornable", "r": "Retornable", "vidrio": "Vidrio",
    "laton": "Latón", "lata": "Lata", "rosa": "Rosa", "blanco": "Blanco", "blanca": "Blanca",
    "azul": "Azul", "rojo": "Rojo", "roja": "Roja", "verde": "Verde", "negro": "Negro",
    "negra": "Negra", "amarillo": "Amarillo", "amarilla": "Amarilla", "morado": "Morado",
    "dorado": "Dorado", "plata": "Plata", "oscura": "Oscura", "obscura": "Oscura", "clara": "Clara",
}

# Palabras de tamano: si no hay presentacion numerica, sirven de presentacion libre
TAMANOS = {"chico": "Chico", "chica": "Chica", "ch": "Chico", "mediano": "Mediano", "mediana": "Mediana",
           "med": "Mediano", "grande": "Grande", "gde": "Grande", "familiar": "Familiar", "jumbo": "Jumbo",
           "mega": "Mega", "individual": "Individual"}

# Unidades de presentacion (clave sin acentos -> unidad canonica de src/utils/presentacion.ts)
UNIDADES = {
    "g": "g", "gr": "g", "grs": "g", "grm": "g", "grms": "g", "gm": "g", "gms": "g", "gramo": "g", "gramos": "g",
    "kg": "kg", "kgs": "kg", "kilo": "kg", "kilos": "kg", "k": "kg",
    "ml": "ml", "mililitro": "ml", "mililitros": "ml", "mls": "ml", "cc": "ml",
    "l": "L", "lt": "L", "lts": "L", "ltr": "L", "ltrs": "L", "litro": "L", "litros": "L",
    "pz": "pza", "pza": "pza", "pzas": "pza", "pzs": "pza", "pieza": "pza", "piezas": "pza",
    "paq": "paq", "paquete": "paq", "paquetes": "paq",
    "sobre": "sobre", "sobres": "sobre", "rollo": "rollo", "rollos": "rollo",
}

BEBIDAS = {"Refresco", "Agua", "Agua mineral", "Jugo", "Té", "Bebida", "Bebida isotónica", "Suero oral",
           "Bebida energética", "Cerveza", "Bebida preparada", "Leche", "Yogurt bebible"}

# Departamentos: clave -> clave canonica (erratas y duplicados conocidos)
ALIAS_DEPARTAMENTOS = {
    "tigere": "tigre", "yaplait": "yoplait", "rabit": "rabbit", "sabromex": "sabormex",
    "dulcertia": "dulceria", "modelez": "mondelez", "paps sol": "sol papas", "central": "la central",
    "botna dana": "dana", "michelada": "micheladas", "sima": "sigma", "bocados": "bokados",
    "ssabri": "sabritas", "maccormik": "mccormick", "alimtos": "alimentos", "sin departamento": "general",
}
# Nombre bonito de departamentos cuya forma canonica no se deduce con Sentence case
NOMBRES_DEPARTAMENTO = {
    "coca cola": "Coca-Cola", "la costena": "La Costeña", "mccormick": "McCormick", "guna abarrotes": "Guna Abarrotes",
    "guna mascotas": "Guna Mascotas", "guna dulces": "Guna Dulces", "3 hermanos": "3 Hermanos",
    "tia rosa": "Tía Rosa", "la sierra": "La Sierra", "san marcos": "San Marcos", "del monte": "Del Monte",
    "penafiel": "Peñafiel", "kelloggs": "Kellogg's", "red cola": "Red Cola", "la central": "La Central",
    "master snacks": "Master Snacks", "botanas leo": "Botanas Leo", "clemente jacques": "Clemente Jacques",
    "sol papas": "Papas Sol", "la moderna": "La Moderna", "pall mall": "Pall Mall", "mercado libre": "Mercado Libre",
    "tostadas jalisco": "Tostadas Jalisco", "carnes frias": "Carnes frías", "chiles secos": "Chiles secos",
    "vinos y licores": "Vinos y licores", "alimento pajaros": "Alimento para pájaros",
    "alimento gatos": "Alimento para gatos", "alimento perro": "Alimento para perro",
    "alimento pollo": "Alimento para pollo", "de carne": "De carne", "dhl": "DHL", "ghd": "GHD",
    "tepsa": "TEPSA", "general": "General", "mondelez": "Mondelez", "nescafe": "Nescafé", "nestle": "Nestlé",
    "rabbit": "Rabbit", "sabormex": "Sabormex",
}
# Departamentos que en realidad son una marca: sirven de marca cuando la descripcion no trae una
DEPARTAMENTO_MARCA = {
    "bimbo": "Bimbo", "tia rosa": "Tía Rosa", "barcel": "Barcel", "sabritas": "Sabritas", "la costena": "La Costeña",
    "coca cola": None, "herdez": "Herdez", "mccormick": "McCormick", "nescafe": "Nescafé", "tecate": "Tecate",
    "nestle": "Nestlé", "holanda": "Holanda", "lala": "Lala", "alpura": "Alpura", "penafiel": "Peñafiel",
    "encanto": "Encanto", "marlboro": "Marlboro", "pedigree": "Pedigree", "kelloggs": "Kellogg's",
    "orbit": "Orbit", "bokados": "Bokados", "marinela": "Marinela", "gamesa": "Gamesa", "jumex": "Jumex",
    "ricolino": "Ricolino", "red cola": "Red Cola", "pepsi": None, "boing": "Boing", "danone": "Danone",
    "ferrero": "Ferrero", "yoplait": "Yoplait", "jarritos": "Jarritos", "bonafont": "Bonafont",
    "kinder": "Kinder", "clemente jacques": "Clemente Jacques", "knorr": "Knorr", "la moderna": "La Moderna",
    "modelo": "Modelo", "pall mall": "Pall Mall", "colgate": "Colgate", "purina": "Purina", "whiskas": "Whiskas",
    "sabormex": "Sabormex", "montana": "Montana", "corona": "Corona", "charras": "Charras", "la sierra": "La Sierra",
    "san marcos": "San Marcos", "del monte": "Del Monte", "fud": "Fud", "sigma": None, "suandy": "Suandy",
    "botanas leo": "Leo", "leo": "Leo", "bonafina": "Bonafina", "3 hermanos": "3 Hermanos",
}


# ---------------------------------------------------------------------------
# Catalogos simples: departamentos y proveedores
# ---------------------------------------------------------------------------


def clave_departamento(nombre: str | None) -> str:
    k = clave(nombre)
    k = ALIAS_DEPARTAMENTOS.get(k, k)
    return k or "general"


def nombre_departamento(k: str, originales: list[str]) -> str:
    if k in NOMBRES_DEPARTAMENTO:
        return NOMBRES_DEPARTAMENTO[k]
    for canonica, (alias, _) in MARCAS.items():
        if k in alias:
            return canonica
    # Sentence case de la variante original sin errata con mas letras minusculas (la mas "limpia")
    candidatos = [o for o in originales if clave(o) == k]
    if not candidatos:
        return sentence_case(k) if k else "General"
    mejor = max(candidatos, key=lambda o: (sum(1 for c in o if c.islower()), -len(o)))
    return sentence_case(mejor)


def normalizar_catalogo_simple(filas: list[dict], clave_fn=clave) -> tuple[list[dict], dict]:
    """Deduplica por clave. Devuelve (entradas, mapa id_eleventa -> indice)."""
    grupos: dict[str, dict] = {}
    mapa: dict = {}
    for f in filas:
        nombre = limpiar_espacios(f.get("nombre"))
        k = clave_fn(nombre) if nombre else ""
        if not k:
            continue
        g = grupos.setdefault(k, {"clave": k, "originales": [], "ids_eleventa": [], "direccion": None, "telefono": None})
        if nombre not in g["originales"]:
            g["originales"].append(nombre)
        g["ids_eleventa"].append(f["id"])
        g["direccion"] = g["direccion"] or limpiar_espacios(f.get("direccion")) or None
        g["telefono"] = g["telefono"] or limpiar_espacios(f.get("telefono")) or None
        mapa[f["id"]] = k
    return list(grupos.values()), mapa


# ---------------------------------------------------------------------------
# Analisis de una descripcion
# ---------------------------------------------------------------------------

_RE_NUM_UNIDAD = re.compile(r"^(\d+(?:[.,]\d+)?|\d+/\d+)([a-z]+)\.?$")
_RE_NUM = re.compile(r"^(\d+(?:[.,]\d+)?|\d+/\d+)$")


def _numero(texto: str) -> float | None:
    try:
        if "/" in texto:
            a, b = texto.split("/")
            return float(a) / float(b) if float(b) else None
        return float(texto.replace(",", "."))
    except ValueError:
        return None


def texto_cantidad(c: float) -> str:
    r = round(c, 3)
    return str(int(r)) if r == int(r) else repr(r)


def construir_presentacion(cantidad: float | None, unidad: str | None) -> str | None:
    """Mismo texto canonico que src/utils/presentacion.ts: (600, 'ml') -> '600 ml'."""
    if cantidad is None or unidad is None:
        return None
    r = round(cantidad, 3)
    if r <= 0 or r > 100000:
        return None
    return f"{texto_cantidad(r)} {unidad}"


def _sanear_unidad(cantidad: float, unidad: str) -> tuple[float, str]:
    # "Zucaritas 260 Kg" o "Agua 600 L" son erratas: kg/L con cantidades enormes son g/ml
    if unidad == "kg" and cantidad >= 50:
        return cantidad, "g"
    if unidad == "L" and cantidad >= 50:
        return cantidad, "ml"
    return cantidad, unidad


def clave_token(token: str) -> str:
    """Clave de una palabra conservando el punto decimal: "1.5Lt" -> "1.5lt", "Gde." -> "gde", "&" -> "y"."""
    t = sin_acentos(token).lower()
    if t == "&":
        return "y"
    t = re.sub(r"[^a-z0-9.,/]", "", t)
    return t.strip(".,/")


def _tokenizar(descripcion: str) -> list[str]:
    t = limpiar_espacios(descripcion)
    t = re.sub(r"(?<=\d)\s*-\s*(?=[A-Za-z])", " ", t)
    t = re.sub(r"(?<=[A-Za-zñÑáéíóúÁÉÍÓÚ]{2})-(?=[A-Za-zñÑáéíóúÁÉÍÓÚ]{2})", " ", t)
    t = re.sub(r"(?i)\baceite\s+1\s*-?\s*2\s*-?\s*3\b", "Aceite UNODOSTRES", t)  # marca 1-2-3, no "123 L"
    # separa "Lata473ml" -> "Lata 473ml" y "(600ml)" -> "600ml"
    t = re.sub(r"[()\[\]{}\"]", " ", t)
    t = re.sub(r"(?<=[A-Za-zñÑ])(?=\d+(?:[.,]\d+)?(?:ml|gr|g|kg|lt|l|pz|pzs|pza)\b)", " ", t, flags=re.I)
    return [x for x in t.split(" ") if x and x not in {"-", "/", ".", ",", "+", "*"}]


def _buscar_secuencia(claves: list[str], alias: str, desde: int = 0) -> int:
    partes = alias.split(" ")
    n = len(partes)
    for i in range(desde, len(claves) - n + 1):
        if claves[i:i + n] == partes:
            return i
    return -1


# Alias ordenados de mas largo a mas corto para que "coca cola" gane a "coca"
_ALIAS_MARCAS = sorted(
    ((alias, canonica) for canonica, (aliases, _) in MARCAS.items() for alias in aliases),
    key=lambda x: (-len(x[0].split(" ")), -len(x[0])),
)
_ALIAS_SUBMARCAS = sorted(SUBMARCAS.items(), key=lambda x: (-len(x[0].split(" ")), -len(x[0])))
_ALIAS_SABORES = sorted(SABORES.items(), key=lambda x: (-len(x[0].split(" ")), -len(x[0])))
# Alias de una sola palabra que son demasiado ambiguos para buscarse en cualquier posicion
_SOLO_AL_INICIO = {"sol", "fresca", "roma", "corona", "victoria", "lara", "joya", "presidente", "boost", "volt",
                   "ace", "dove", "torres", "montes", "vero", "estrella", "pronto", "indio", "regio", "legal",
                   "mc", "cj", "moderna", "boka", "bocados", "leo", "lucas", "scott", "jaguar", "donde", "sabori",
                   "selecta", "dolores", "vick", "lm", "gv", "faros", "montana", "camel", "lechera", "nido", "picot", "pepto",
                   "clavel", "embada", "embasa", "rocio", "rociio", "morelia", "kraft", "hormel", "fud"}
_PERMITIDOS_EN_CUALQUIER_POSICION_AUNQUE_AMBIGUOS = {"mc", "cj", "lm", "gv", "fud", "embada", "embasa", "rocio", "rociio",
                                                     "picot", "lechera", "legal", "kraft"}


def analizar_descripcion(descripcion: str, marca_departamento: str | None = None) -> dict:
    """Separa marca, nombre base, presentacion y sabor de una descripcion libre."""
    tokens = _tokenizar(descripcion or "")
    claves = [clave_token(t) for t in tokens]
    usados = [not k for k in claves]  # simbolos sueltos ("+", "#") no forman parte del nombre

    # 1. Presentacion: se busca de derecha a izquierda (casi siempre va al final)
    cantidad = unidad = None
    for i in range(len(tokens) - 1, -1, -1):
        k = claves[i]
        m = _RE_NUM_UNIDAD.match(k)
        if m and m.group(2) in UNIDADES:
            c = _numero(m.group(1))
            if c:
                cantidad, unidad = c, UNIDADES[m.group(2)]
                usados[i] = True
                break
        if m and m.group(2) == "s" and k[:-1].isdigit() and 5 <= int(k[:-1]) <= 40:
            cantidad, unidad = float(k[:-1]), "pza"  # "20s" de cigarros
            usados[i] = True
            break
        if _RE_NUM.match(k) and i + 1 < len(tokens) and claves[i + 1] in UNIDADES and not usados[i + 1]:
            c = _numero(k)
            if c:
                cantidad, unidad = c, UNIDADES[claves[i + 1]]
                usados[i] = usados[i + 1] = True
                break
    # Multipaquete: "Coca 2lt 9pza", "Centenario 950ml Caja 12pzs". La pieza suelta es la presentacion y el
    # paquete pasa a variante ("Caja 12 pza"), asi queda en la misma familia que la pieza individual.
    paquete = None
    if unidad == "pza":
        for i in range(len(tokens) - 1, -1, -1):
            if usados[i]:
                continue
            m = _RE_NUM_UNIDAD.match(claves[i])
            if m and m.group(2) in UNIDADES and UNIDADES[m.group(2)] in ("g", "kg", "ml", "L"):
                c = _numero(m.group(1))
                if c:
                    contenedor = "Caja"  # "Paquete" si no dice caja
                    idx_caja = [j for j, k in enumerate(claves) if k == "caja" and not usados[j]]
                    if idx_caja:
                        usados[idx_caja[0]] = True
                    else:
                        contenedor = "Paquete"
                    paquete = f"{contenedor} {texto_cantidad(cantidad)} pza"
                    cantidad, unidad = c, UNIDADES[m.group(2)]
                    usados[i] = True
                    break
    if cantidad is None:
        # "Aceite 1-2-3 Litro", "Azucar Kilo", "Medio Litro"
        for i, k in enumerate(claves):
            if k in ("litro", "kilo") and not usados[i]:
                medio = i > 0 and claves[i - 1] == "medio"
                cantidad, unidad = (0.5 if medio else 1.0), ("L" if k == "litro" else "kg")
                usados[i] = True
                if medio:
                    usados[i - 1] = True
                break
    if cantidad is not None:
        cantidad, unidad = _sanear_unidad(cantidad, unidad)

    # 2. Marca (alias completos de marcas conocidas; se quitan del nombre)
    marca = None
    familia_defecto = None
    for alias, canonica in _ALIAS_MARCAS:
        pos = _buscar_secuencia(claves, alias)
        while pos >= 0 and any(usados[pos:pos + len(alias.split(" "))]):
            pos = _buscar_secuencia(claves, alias, pos + 1)
        if pos < 0:
            continue
        if alias in _SOLO_AL_INICIO and pos != 0 and alias not in _PERMITIDOS_EN_CUALQUIER_POSICION_AUNQUE_AMBIGUOS:
            continue
        marca = canonica
        familia_defecto = MARCAS[canonica][1]
        for j in range(pos, pos + len(alias.split(" "))):
            usados[j] = True
        break

    # 3. Sub-marca (Gansito, Zucaritas...): el nombre se queda, la marca es la del fabricante
    if marca is None:
        for alias, fabricante in _ALIAS_SUBMARCAS:
            if _buscar_secuencia(claves, alias) >= 0:
                marca = fabricante
                break
    if marca is None and marca_departamento:
        marca = marca_departamento
        familia_defecto = MARCAS.get(marca, (None, None))[1]

    # 4. Bebidas con numero suelto: "Coca Cola 2.5 Retornable", "Coca Cola Vidrio R 235"
    if cantidad is None and familia_defecto in BEBIDAS:
        for i, k in enumerate(claves):
            if usados[i] or not _RE_NUM.match(k):
                continue
            c = _numero(k)
            if c and c <= 3.5:
                cantidad, unidad = c, "L"
            elif c and 150 <= c <= 3000 and c == int(c):
                cantidad, unidad = c, "ml"
            else:
                continue
            usados[i] = True
            break

    restantes = [i for i in range(len(tokens)) if not usados[i]]

    # 5. "U" al final = pieza suelta
    if restantes and claves[restantes[-1]] == "u":
        usados[restantes[-1]] = True
        if cantidad is None:
            cantidad, unidad = 1.0, "pza"
        restantes = restantes[:-1]

    # 6. Sabores y variantes (nunca la primera palabra del nombre: "Queso Oaxaca" no es sabor Queso),
    #    salvo que la marca tenga nombre base por defecto: "Boing Uva" -> Jugo, sabor Uva
    sabores: list[tuple[int, str]] = []
    primera = restantes[0] if restantes and not familia_defecto else -1
    for alias, canonica in _ALIAS_SABORES:
        partes = alias.split(" ")
        pos = 0
        while True:
            pos = _buscar_secuencia(claves, alias, pos)
            if pos < 0:
                break
            rango = range(pos, pos + len(partes))
            if pos != primera and not any(usados[j] for j in rango):
                sabores.append((pos, canonica))
                for j in rango:
                    usados[j] = True
            pos += 1
    restantes = [i for i in range(len(tokens)) if not usados[i]]
    primera = restantes[0] if restantes and not familia_defecto else -1
    for i in restantes:
        if i != primera and claves[i] in VARIANTES and (len(restantes) > 1 or familia_defecto):
            sabores.append((i, VARIANTES[claves[i]]))
            usados[i] = True
    restantes = [i for i in range(len(tokens)) if not usados[i]]
    # "Rexona Mini 30ml", "Carnation Mini": solo queda un tamano y la marca tiene nombre por defecto
    if familia_defecto and restantes and all(claves[i] in TAMANOS or claves[i] == "mini" for i in restantes):
        if cantidad is None and len(restantes) == 1 and claves[restantes[0]] in TAMANOS:
            pass  # se resuelve abajo como presentacion libre
        else:
            for i in restantes:
                sabores.append((i, TAMANOS.get(claves[i], "Mini")))
                usados[i] = True
            restantes = []

    # 7. Tamano libre ("Farolito Grande") si no hubo presentacion numerica
    presentacion_libre = None
    if cantidad is None and (len(restantes) > 1 or (familia_defecto and restantes)) and claves[restantes[-1]] in TAMANOS:
        presentacion_libre = TAMANOS[claves[restantes[-1]]]
        usados[restantes[-1]] = True
        restantes = restantes[:-1]

    # 8. Nombre base: lo que queda, sin conectores sueltos en los extremos
    while restantes and claves[restantes[0]] in CONECTORES:
        restantes = restantes[1:]
    while restantes and claves[restantes[-1]] in CONECTORES:
        restantes = restantes[:-1]
    nombre = " ".join(tokens[i] for i in restantes)
    nombre = re.sub(r"\s+", " ", re.sub(r"[,;:]+$", "", nombre)).strip(" .-/")

    sabores.sort()
    # "Kinder Chocolate": el sabor que repite el nombre por defecto no aporta nada
    if not nombre and familia_defecto:
        sabores = [s for s in sabores if clave(s[1]) != clave(familia_defecto)]
    sabor_txt = " ".join(s for _, s in sabores) if sabores else None
    if sabor_txt:
        sabor_txt = sabor_txt[:1].upper() + sabor_txt[1:].lower()
        sabor_txt = " ".join(palabra_bonita(p, i == 0) for i, p in enumerate(sabor_txt.split(" ")))
    if paquete:
        sabor_txt = f"{sabor_txt} {paquete[0].lower()}{paquete[1:]}" if sabor_txt else paquete

    if not nombre:
        if familia_defecto:
            nombre = familia_defecto
        elif sabor_txt:
            nombre, sabor_txt = sabor_txt, None
        elif marca:
            nombre, marca = marca, None
        else:
            nombre = limpiar_espacios(descripcion) or "Producto"

    nombre = sentence_case(nombre)
    if cantidad is not None:
        presentacion = construir_presentacion(cantidad, unidad)
        if presentacion is None:
            cantidad = unidad = None
    else:
        presentacion = presentacion_libre
    return {
        "marca": marca,
        "familia": nombre,
        "presentacion": presentacion,
        "presentacion_cantidad": round(cantidad, 3) if cantidad is not None and presentacion else None,
        "presentacion_unidad": unidad if cantidad is not None and presentacion else None,
        "sabor": sabor_txt,
    }


def parsear_presentacion(texto: str | None) -> tuple[float | None, str | None, str | None]:
    """'600ml' -> (600, 'ml', '600 ml'); texto libre -> (None, None, texto)."""
    t = limpiar_espacios(texto)
    if not t:
        return None, None, None
    m = re.match(r"^\s*(\d+(?:[.,]\d+)?)\s*([A-Za-z]+)\s*$", t)
    if m and clave(m.group(2)) in UNIDADES:
        c = _numero(m.group(1))
        u = UNIDADES[clave(m.group(2))]
        p = construir_presentacion(c, u)
        if p:
            return round(c, 3), u, p
    return None, None, t


# ---------------------------------------------------------------------------
# Catalogo completo
# ---------------------------------------------------------------------------


def normalizar(datos: dict, correcciones: dict | None = None) -> dict:
    """
    datos: {"departamentos": [...], "proveedores": [...], "productos": [...]} con el formato de
    etl/exportar_catalogo.py. Un producto puede traer "historico": True (eliminado en Eleventa pero
    con ventas) y "activo": False.
    Devuelve el catalogo normalizado (ver estructura en el JSON de salida).
    """
    correcciones = correcciones or {}

    # Departamentos
    deps, mapa_dep = normalizar_catalogo_simple(datos.get("departamentos", []), clave_departamento)
    departamentos = {}
    for g in deps:
        departamentos[g["clave"]] = {
            "nombre": nombre_departamento(g["clave"], g["originales"]),
            "originales": g["originales"],
            "ids_eleventa": g["ids_eleventa"],
            "productos": 0,
        }
    # Nombres repetidos tras embellecer (p. ej. "Peñafiel" desde dos claves) se fusionan
    por_nombre: dict[str, str] = {}
    for k, d in list(departamentos.items()):
        kn = clave(d["nombre"])
        if kn in por_nombre and por_nombre[kn] != k:
            destino = departamentos[por_nombre[kn]]
            destino["originales"] += d["originales"]
            destino["ids_eleventa"] += d["ids_eleventa"]
            for idd, kk in list(mapa_dep.items()):
                if kk == k:
                    mapa_dep[idd] = por_nombre[kn]
            del departamentos[k]
        else:
            por_nombre[kn] = k

    # Proveedores
    provs, mapa_prov = normalizar_catalogo_simple(datos.get("proveedores", []))
    proveedores = {}
    for g in provs:
        mejor = max(g["originales"], key=lambda o: (sum(1 for c in o if c.islower()), -len(o)))
        proveedores[g["clave"]] = {
            "nombre": sentence_case(mejor) if mejor.isupper() or mejor.islower() else mejor,
            "originales": g["originales"],
            "ids_eleventa": g["ids_eleventa"],
            "direccion": g["direccion"],
            "telefono": g["telefono"],
        }

    # Productos -> variantes analizadas
    variantes = []
    for p in datos.get("productos", []):
        codigo = (p.get("codigo") or "").strip()
        if not codigo:
            continue
        descripcion = limpiar_espacios(p.get("descripcion")) or codigo
        dep_k = mapa_dep.get(p.get("dept_id"))
        if dep_k is None or dep_k not in departamentos:
            dep_k = "general"
            if "general" not in departamentos:
                departamentos["general"] = {"nombre": "General", "originales": [], "ids_eleventa": [], "productos": 0}
        marca_dep = DEPARTAMENTO_MARCA.get(dep_k)
        a = analizar_descripcion(descripcion, marca_dep)
        corr = correcciones.get(codigo) or correcciones.get(p.get("codigo") or "")
        if corr:
            for campo in ("marca", "familia", "sabor"):
                if campo in corr:
                    a[campo] = limpiar_espacios(corr[campo]) or None
            if "presentacion" in corr:
                c, u, txt = parsear_presentacion(corr["presentacion"])
                a["presentacion_cantidad"], a["presentacion_unidad"], a["presentacion"] = c, u, txt
            if not a["familia"]:
                a["familia"] = descripcion
        granel = (p.get("tventa") or "U").upper().startswith("D")
        controla = (p.get("inventario") is None) or float(p.get("inventario") or 0) != -1
        historico = bool(p.get("historico"))
        variantes.append({
            "codigo": codigo,
            "descripcion_original": descripcion,
            "departamento": dep_k,
            "proveedor": mapa_prov.get(p.get("prov_id")),
            "tipo_venta": "granel" if granel else "unidad",
            "controla_inventario": controla,
            "activo": not historico and p.get("activo", True) is not False,
            "historico": historico,
            "corregido": bool(corr),
            **a,
            "precio_costo": round(float(p.get("pcosto") or 0), 2),
            "precio_venta": round(float(p.get("pventa") or 0), 2),
            "precio_mayoreo": round(float(p.get("mayoreo") or 0), 2),
            "existencia_eleventa": p.get("inventario"),
            "inventario_minimo": max(0.0, float(p.get("inv_minimo") or 0)),
            "inventario_maximo": max(0.0, float(p.get("inv_maximo") or 0)),
            "componentes": p.get("componentes"),
            "impuestos": p.get("impuestos"),
            "dept_id_eleventa": p.get("dept_id"),
        })

    # Agrupacion en familias
    grupos: dict[tuple, list[dict]] = collections.OrderedDict()
    for v in sorted(variantes, key=lambda v: (clave(v["marca"]), clave(v["familia"]), v["codigo"])):
        k = (clave(v["marca"]), clave(v["familia"]), v["tipo_venta"], v["controla_inventario"], v["historico"])
        grupos.setdefault(k, []).append(v)

    familias = []
    duplicados = []
    for k, miembros in grupos.items():
        # Se reparten en sub-familias para que (presentacion, sabor) no se repita
        subfamilias: list[dict] = []
        for v in sorted(miembros, key=lambda v: (not v["activo"], v["codigo"])):
            llave = (clave(v["presentacion"]), clave(v["sabor"]))
            destino = None
            for sf in subfamilias:
                if llave not in sf["llaves"]:
                    destino = sf
                    break
            if destino is not subfamilias[0] if subfamilias else False:
                otro = subfamilias[0]["llaves"][llave]
                duplicados.append({"codigo": v["codigo"], "descripcion": v["descripcion_original"],
                                   "choca_con": otro["codigo"], "descripcion_choque": otro["descripcion_original"]})
            if destino is None:
                destino = {"llaves": {}, "variantes": []}
                subfamilias.append(destino)
            destino["llaves"][llave] = v
            destino["variantes"].append(v)
        for sf in subfamilias:
            vs = sf["variantes"]
            conteo = collections.Counter(v["departamento"] for v in vs)
            dep = sorted(conteo.items(), key=lambda x: (-x[1], departamentos[x[0]]["nombre"]))[0][0]
            nombres = collections.Counter(v["familia"] for v in vs)
            nombre = sorted(nombres.items(), key=lambda x: (-x[1], x[0]))[0][0]
            familias.append({
                "nombre": nombre,
                "marca": vs[0]["marca"],
                "departamento": departamentos[dep]["nombre"],
                "departamento_clave": dep,
                "tipo_venta": vs[0]["tipo_venta"],
                "controla_inventario": vs[0]["controla_inventario"],
                "activo": any(v["activo"] for v in vs),
                "variantes": sorted(vs, key=lambda v: (v["presentacion_unidad"] or "", v["presentacion_cantidad"] or 0,
                                                       clave(v["presentacion"]), clave(v["sabor"]), v["codigo"])),
            })
    familias.sort(key=lambda f: (clave(f["marca"]), clave(f["nombre"]), f["tipo_venta"], not f["activo"],
                                 f["variantes"][0]["codigo"]))
    for i, f in enumerate(familias, start=1):
        f["id"] = i
        for v in f["variantes"]:
            departamentos[v["departamento"]]["productos"] += 1
            v["departamento_cambiado"] = v["departamento"] != f["departamento_clave"]

    marcas = collections.Counter(f["marca"] for f in familias for _ in f["variantes"] if f["marca"])
    resumen = {
        "productos": len(variantes),
        "productos_activos": sum(1 for v in variantes if v["activo"]),
        "productos_historicos": sum(1 for v in variantes if v["historico"]),
        "familias": len(familias),
        "familias_con_varias_variantes": sum(1 for f in familias if len(f["variantes"]) > 1),
        "marcas": len(marcas),
        "productos_con_marca": sum(marcas.values()),
        "productos_con_presentacion_numerica": sum(1 for v in variantes if v["presentacion_cantidad"] is not None),
        "productos_con_sabor": sum(1 for v in variantes if v["sabor"]),
        "departamentos_eleventa": len(datos.get("departamentos", [])),
        "departamentos": len(departamentos),
        "proveedores_eleventa": len(datos.get("proveedores", [])),
        "proveedores": len(proveedores),
        "posibles_duplicados": len(duplicados),
        "productos_que_cambian_de_departamento": sum(1 for f in familias for v in f["variantes"] if v["departamento_cambiado"]),
        "productos_corregidos_a_mano": sum(1 for v in variantes if v["corregido"]),
    }
    return {
        "resumen": resumen,
        "departamentos": sorted(departamentos.values(), key=lambda d: clave(d["nombre"])),
        "proveedores": sorted(proveedores.values(), key=lambda p: clave(p["nombre"])),
        "marcas": [{"nombre": m, "productos": n} for m, n in sorted(marcas.items(), key=lambda x: clave(x[0]))],
        "familias": familias,
        "posibles_duplicados": duplicados,
    }


def a_json_legible(resultado: dict, origen: str) -> dict:
    """Version para revision humana: sin claves internas y con la descripcion original al lado."""
    familias = []
    for f in resultado["familias"]:
        familias.append({
            "id": f["id"],
            "marca": f["marca"],
            "familia": f["nombre"],
            "departamento": f["departamento"],
            "tipo_venta": f["tipo_venta"],
            "controla_inventario": f["controla_inventario"],
            "activo": f["activo"],
            "variantes": [{
                "codigo": v["codigo"],
                "descripcion_eleventa": v["descripcion_original"],
                "nombre_completo": " ".join(x for x in [f["marca"], f["nombre"], v["presentacion"]] if x)
                + (f" · {v['sabor']}" if v["sabor"] else ""),
                "presentacion": v["presentacion"],
                "presentacion_cantidad": v["presentacion_cantidad"],
                "presentacion_unidad": v["presentacion_unidad"],
                "sabor": v["sabor"],
                "precio_venta": v["precio_venta"],
                "precio_costo": v["precio_costo"],
                **({"historico": True} if v["historico"] else {}),
                **({"corregido_a_mano": True} if v["corregido"] else {}),
                **({"departamento_eleventa": v["departamento"]} if v["departamento_cambiado"] else {}),
            } for v in f["variantes"]],
        })
    return {
        "generado_en": datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
        "origen": origen,
        "resumen": resultado["resumen"],
        "departamentos": [{"nombre": d["nombre"], "productos": d["productos"], "nombres_en_eleventa": d["originales"]}
                          for d in resultado["departamentos"]],
        "proveedores": [{"nombre": p["nombre"], "nombres_en_eleventa": p["originales"]} for p in resultado["proveedores"]],
        "marcas": resultado["marcas"],
        "posibles_duplicados": resultado["posibles_duplicados"],
        "familias": familias,
    }


def cargar_correcciones(ruta: str) -> dict:
    if not os.path.exists(ruta):
        return {}
    with open(ruta, encoding="utf-8") as f:
        datos = json.load(f)
    return {k.strip(): v for k, v in datos.items() if not k.startswith("_")}


def main() -> int:
    aqui = os.path.dirname(os.path.abspath(__file__))
    ap = argparse.ArgumentParser(description="Normaliza el catalogo exportado de Eleventa")
    ap.add_argument("--entrada", default=os.path.join(aqui, "catalogo_eleventa.json"))
    ap.add_argument("--salida", default=os.path.join(aqui, "catalogo_normalizado.json"))
    ap.add_argument("--correcciones", default=os.path.join(aqui, "correcciones_catalogo.json"))
    args = ap.parse_args()
    with open(args.entrada, encoding="utf-8") as f:
        datos = json.load(f)
    resultado = normalizar(datos, cargar_correcciones(args.correcciones))
    with open(args.salida, "w", encoding="utf-8") as f:
        json.dump(a_json_legible(resultado, os.path.basename(args.entrada)), f, ensure_ascii=False, indent=2)
    print(json.dumps(resultado["resumen"], ensure_ascii=False, indent=2))
    print(f"Escrito {args.salida}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
