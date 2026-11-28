//! El servidor de punta a punta, sin stdio: los mismos mensajes que manda un
//! cliente MCP, procesados por `procesar`. Las herramientas hablan con un
//! servidor de canal falso que hace de app (`canal_falso.rs`).

use super::*;
use crate::canal::falso::{canal_de_prueba, levantar};
use mycelium_vault::registro::VaultRef;

/// Un servidor con un vault resuelto. La carpeta existe (las herramientas leen
/// `.mycelium/preferencias.json`) y el canal es uno de prueba, sin nadie.
fn con_vault(nombre: &str, control: Option<bool>) -> Estado {
    let raiz = std::env::temp_dir().join(format!("mycelium-mcp-srv-{nombre}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&raiz);
    std::fs::create_dir_all(raiz.join(".mycelium")).unwrap();
    if let Some(c) = control {
        std::fs::write(raiz.join(".mycelium/preferencias.json"), format!(r#"{{"controlIa":{c}}}"#)).unwrap();
    }
    let v = VaultResuelto {
        registrado: VaultRef { ruta: raiz.to_string_lossy().to_string(), nombre: "Prueba".into(), ultimo_acceso: None },
        raiz,
        origen: "test",
    };
    Estado { vault: Ok(v), canal: canal_de_prueba(nombre), espera: Some(std::time::Duration::from_secs(5)), confirmacion: None }
}

fn uno(e: &mut Estado, msg: Value) -> Value {
    let mut r = procesar(e, &msg.to_string());
    assert_eq!(r.len(), 1, "{r:?}");
    r.remove(0)
}

/// Llama a una herramienta y devuelve `(texto, es_error)`.
fn llamar(e: &mut Estado, nombre: &str, args: Value) -> (String, bool) {
    let r = uno(e, json!({"jsonrpc":"2.0","id":9,"method":"tools/call","params":{"name":nombre,"arguments":args}}));
    let res = &r["result"];
    (res["content"][0]["text"].as_str().unwrap_or_default().to_string(), res["isError"].as_bool().unwrap())
}

#[test]
fn habla_mcp_de_punta_a_punta() {
    let mut e = con_vault("mcp", None);
    let ruta = e.vault.as_ref().unwrap().registrado.ruta.clone();
    let ini = uno(
        &mut e,
        json!({"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18"}}),
    );
    assert_eq!(ini["result"]["protocolVersion"], "2025-06-18");
    assert!(ini["result"]["capabilities"]["tools"].is_object());
    assert_eq!(ini["result"]["serverInfo"]["name"], "mycelium");
    let instr = ini["result"]["instructions"].as_str().unwrap();
    assert!(instr.contains(&format!("«Prueba» ({ruta})")), "{instr}");
    // Una notificación no se responde.
    assert!(procesar(&mut e, r#"{"jsonrpc":"2.0","method":"notifications/initialized"}"#).is_empty());
    let lista = uno(&mut e, json!({"jsonrpc":"2.0","id":2,"method":"tools/list"}));
    let nombres: Vec<&str> =
        lista["result"]["tools"].as_array().unwrap().iter().map(|t| t["name"].as_str().unwrap()).collect();
    assert_eq!(
        nombres,
        [
            "mycelium_estado",
            "mycelium_abrir",
            "mycelium_dividir",
            "mycelium_recordatorios",
            "mycelium_recordatorio_crear",
            "mycelium_recordatorio_editar",
            "mycelium_recordatorio_completar",
            "mycelium_recordatorio_borrar",
            "mycelium_renombrar",
            "mycelium_mover",
            "mycelium_borrar",
            "mycelium_papelera",
            "mycelium_diccionario",
            "mycelium_buscar",
            "mycelium_enlaces",
            "mycelium_base",
            "mycelium_salud",
            "mycelium_validar_nota",
            "mycelium_sesion",
            "mycelium_reservar",
            "mycelium_diagnosticos",
            "mycelium_bandeja",
            "mycelium_tablero",
        ]
    );
    for t in lista["result"]["tools"].as_array().unwrap() {
        assert_eq!(t["inputSchema"]["type"], "object", "{t}");
    }
    assert_eq!(uno(&mut e, json!({"jsonrpc":"2.0","id":3,"method":"ping"}))["result"], json!({}));

    let x = uno(&mut e, json!({"jsonrpc":"2.0","id":5,"method":"no/existe"}));
    assert_eq!(x["error"]["code"], protocolo::METHOD_NOT_FOUND);
    let x = uno(&mut e, json!({"jsonrpc":"2.0","id":6,"method":"tools/call","params":{"name":"vault_buscar"}}));
    assert_eq!(x["error"]["code"], protocolo::INVALID_PARAMS, "la búsqueda ya no existe");
    let x = uno(&mut e, json!({"jsonrpc":"2.0","id":7,"method":"tools/call","params":{}}));
    assert_eq!(x["error"]["code"], protocolo::INVALID_PARAMS);
    assert_eq!(procesar(&mut e, "{no es json")[0]["error"]["code"], protocolo::PARSE_ERROR);
}

#[test]
fn atiende_un_lote_y_no_responde_las_notificaciones() {
    let mut e = con_vault("lote", None);
    let r = procesar(
        &mut e,
        r#"[{"jsonrpc":"2.0","id":1,"method":"ping"},{"jsonrpc":"2.0","method":"notifications/initialized"},{"jsonrpc":"2.0","id":2,"method":"tools/list"}]"#,
    );
    assert_eq!(r.len(), 2);
    assert_eq!(r[0]["id"], 1);
    assert_eq!(r[1]["id"], 2);
}

#[test]
fn sin_vault_arranca_igual_y_dice_por_que() {
    let mut e = Estado::nuevo(Err("VAULT_DESCONOCIDO: prueba\n  - Notas (C:\\Notas)".into()));
    let ini = uno(&mut e, json!({"jsonrpc":"2.0","id":1,"method":"initialize","params":{}}));
    let instr = ini["result"]["instructions"].as_str().unwrap();
    assert!(instr.contains("VAULT_DESCONOCIDO") && instr.contains("Notas (C:\\Notas)"), "{instr}");
    let lista = uno(&mut e, json!({"jsonrpc":"2.0","id":2,"method":"tools/list"}));
    assert!(lista["result"]["tools"].is_array());
    let (t, err) = llamar(&mut e, "mycelium_estado", json!({}));
    assert!(err && t.starts_with("VAULT_DESCONOCIDO"), "{t}");
    let (t, err) = llamar(&mut e, "mycelium_abrir", json!({"objetivo": "x"}));
    assert!(err && t.contains("Notas (C:\\Notas)"), "{t}");
}

// ── Sin nadie escuchando: app cerrada o control apagado ───────────────────

#[test]
fn con_el_control_apagado_abrir_dice_donde_se_enciende() {
    let mut e = con_vault("apagado", Some(false));
    let (t, err) = llamar(&mut e, "mycelium_abrir", json!({"objetivo": "Plan"}));
    assert!(err, "{t}");
    assert!(t.starts_with("MCP_DESACTIVADO"), "{t}");
    assert!(t.contains("Configuración → Vault"), "{t}");
    // Sin archivo de preferencias también: apagado por defecto.
    let mut e = con_vault("sin-prefs", None);
    assert!(llamar(&mut e, "mycelium_abrir", json!({"objetivo": "Plan"})).0.starts_with("MCP_DESACTIVADO"));
}

#[test]
fn con_el_control_encendido_y_nadie_escuchando_es_app_cerrada() {
    let mut e = con_vault("cerrada", Some(true));
    let (t, err) = llamar(&mut e, "mycelium_abrir", json!({"objetivo": "Plan"}));
    assert!(err && t.starts_with("APP_CERRADA"), "{t}");
    assert!(t.contains("mycelium_estado"), "dice qué sí se puede hacer: {t}");
}

#[test]
fn el_estado_con_la_app_cerrada_responde_igual() {
    let mut e = con_vault("estado-cerrada", Some(true));
    let (t, err) = llamar(&mut e, "mycelium_estado", json!({}));
    assert!(!err, "{t}");
    assert!(t.starts_with("app: cerrada · control: encendido"), "{t}");
    assert!(t.contains("«Prueba»"), "{t}");

    let mut e = con_vault("estado-apagado", Some(false));
    let (t, err) = llamar(&mut e, "mycelium_estado", json!({}));
    assert!(!err && t.contains("control: apagado") && t.contains("Configuración → Vault"), "{t}");
}

// ── Con la app (falsa) escuchando ──────────────────────────────────────────

/// Una app que contesta `estado` y `abrir` como la de verdad.
fn app_falsa(e: &Estado) -> crate::canal::falso::Servidor {
    let vault = e.vault.as_ref().unwrap().registrado.ruta.clone();
    levantar(e.canal.clone(), move |p| {
        assert_eq!(p["vault"], vault.as_str(), "el pedido declara su vault");
        let paneles = json!([
            {"panel": 1, "activo": true, "pestanas": [
                {"titulo": "Plan", "ruta": "docs/Plan.md", "tipo": "nota", "activa": true, "sin_guardar": true},
                {"titulo": "Grafo de conexiones", "ruta": null, "tipo": "grafo", "activa": false, "sin_guardar": false}
            ]}
        ]);
        Some(match p["op"].as_str() {
            Some("estado") => json!({"id": p["id"], "ok": true, "resultado": {"etapa": "lista", "paneles": paneles}}),
            Some("abrir") if p["args"]["objetivo"] == "Inexistente" => json!({"id": p["id"], "ok": false, "error": {
                "codigo": "NO_ENCONTRADO", "mensaje": "No hay ninguna nota «Inexistente».",
                "datos": {"candidatas": [{"titulo": "Existente", "ruta": "a/Existente.md"}]}}}),
            Some("abrir") if p["args"]["objetivo"] == "Repetida" => json!({"id": p["id"], "ok": false, "error": {
                "codigo": "AMBIGUO", "mensaje": "Hay 2 notas «Repetida».",
                "datos": {"rutas": ["a/Repetida.md", "b/Repetida.md"]}}}),
            Some("abrir") => json!({"id": p["id"], "ok": true, "resultado": {
                "abierto": {"titulo": "Plan", "ruta": "docs/Plan.md", "tipo": "nota"},
                "panel": 1, "foco": p["args"]["foco"], "ya_estaba": false,
                "salto": if p["args"]["ir_a"].is_null() { Value::Null } else { json!("Saltó al encabezado «Metas».") },
                "revelado": p["args"]["revelar"], "avisos": [], "paneles": paneles}}),
            _ => json!({"id": p["id"], "ok": false, "error": {"codigo": "INVALIDO", "mensaje": "op desconocida", "datos": null}}),
        })
    })
}

#[test]
fn el_estado_lista_las_pestanas_por_panel() {
    let mut e = con_vault("estado-abierta", Some(true));
    let _app = app_falsa(&e);
    let (t, err) = llamar(&mut e, "mycelium_estado", json!({}));
    assert!(!err, "{t}");
    assert!(t.starts_with("app: abierta · control: encendido"), "{t}");
    assert!(t.contains("Panel 1 (activo):"), "{t}");
    assert!(t.contains("  * Plan — docs/Plan.md [nota] · SIN GUARDAR"), "{t}");
    assert!(t.contains("  - Grafo de conexiones [grafo]"), "{t}");
}

#[test]
fn abrir_dice_el_efecto() {
    let mut e = con_vault("abrir", Some(true));
    let _app = app_falsa(&e);
    let (t, err) = llamar(&mut e, "mycelium_abrir", json!({"objetivo": "Plan", "ir_a": {"encabezado": "Metas"}}));
    assert!(!err, "{t}");
    assert!(t.starts_with("Abrí «Plan — docs/Plan.md» [nota] en el panel 1, en segundo plano"), "{t}");
    assert!(t.contains("Saltó al encabezado «Metas»."), "{t}");
    assert!(t.contains("Panel 1 (activo):"), "y las pestañas que quedaron: {t}");

    let (t, _) = llamar(&mut e, "mycelium_abrir", json!({"objetivo": "Plan", "foco": true, "revelar": true}));
    assert!(t.contains("con el foco") && t.contains("explorador"), "{t}");
}

#[test]
fn los_errores_de_la_app_traen_como_corregir() {
    let mut e = con_vault("errores", Some(true));
    let _app = app_falsa(&e);
    let (t, err) = llamar(&mut e, "mycelium_abrir", json!({"objetivo": "Inexistente"}));
    assert!(err && t.starts_with("NO_ENCONTRADO"), "{t}");
    assert!(t.contains("Existente — a/Existente.md"), "las candidatas: {t}");
    let (t, err) = llamar(&mut e, "mycelium_abrir", json!({"objetivo": "Repetida"}));
    assert!(err && t.starts_with("AMBIGUO") && t.contains("b/Repetida.md"), "{t}");
}

#[test]
fn los_argumentos_invalidos_no_llegan_a_la_app() {
    let mut e = con_vault("invalidos", Some(true));
    // Sin app: si llegaran al canal, el error sería APP_CERRADA.
    for args in [
        json!({}),
        json!({"objetivo": "  "}),
        json!({"objetivo": "x", "ir_a": {"linea": 0}}),
        json!({"objetivo": "x", "ir_a": {"linea": 2, "texto": "y"}}),
        json!({"objetivo": "x", "ir_a": {"pagina": 2}}),
        json!({"objetivo": "x", "ir_a": "Metas"}),
        json!({"objetivo": "x", "foco": "si"}),
    ] {
        let (t, err) = llamar(&mut e, "mycelium_abrir", args.clone());
        assert!(err && t.starts_with("INVALIDO"), "{args} → {t}");
    }
}

#[test]
fn una_app_que_no_contesta_es_ocupada_y_no_cuelga() {
    let mut e = con_vault("muda", Some(true));
    e.espera = Some(std::time::Duration::from_millis(300));
    let _app = levantar(e.canal.clone(), |_| None);
    let (t, err) = llamar(&mut e, "mycelium_estado", json!({}));
    assert!(err && t.starts_with("OCUPADA"), "{t}");
}

#[test]
fn ocupada_con_etapa_se_redacta_entera() {
    let t = crate::herramientas::redactar_error(&json!({
        "codigo": "OCUPADA", "mensaje": "Mycelium está abriendo el vault.",
        "datos": {"etapa": "Leyendo los archivos de la carpeta", "reintentar_en_ms": 1500}
    }));
    assert_eq!(
        t,
        "OCUPADA: Mycelium está abriendo el vault.\nEtapa: Leyendo los archivos de la carpeta. Reintenta en 1.5 s."
    );
}

// ── El calendario (Parte 2) ────────────────────────────────────────────────

/// Una app que atiende el calendario como la de verdad: valida (la validación
/// es suya) y contesta con el efecto ya redactado.
fn app_calendario(e: &Estado) -> crate::canal::falso::Servidor {
    levantar(e.canal.clone(), move |p| {
        let id = p["id"].clone();
        let a = &p["args"];
        Some(match p["op"].as_str() {
            Some("recordatorios") if a["desde"] == "2026-10-01" => json!({"id": id, "ok": true, "resultado": {
                "desde": "2026-10-01", "hasta": "2026-10-07", "ocurrencias": [
                    {"id": "r1", "titulo": "Médico", "fecha": "2026-10-02", "dia": "vie 2 oct", "hora": null,
                     "color": "Coral", "repeticion": "ninguna", "completada": false, "detalle": "Llevar estudios"},
                    {"id": "r2", "titulo": "Reunión", "fecha": "2026-10-05", "dia": "lun 5 oct", "hora": "10:30",
                     "color": "Hifa", "repeticion": "semana", "completada": true, "detalle": ""}
                ]}}),
            Some("recordatorios") => json!({"id": id, "ok": true, "resultado": {"desde": a["desde"], "hasta": a["hasta"], "ocurrencias": []}}),
            Some("recordatorio_crear") if a["color"] == "Violeta" => json!({"id": id, "ok": false, "error": {
                "codigo": "INVALIDO", "mensaje": "`color`: «Violeta» no está en la paleta.", "datos": {"campo": "color"}}}),
            Some("recordatorio_crear") => json!({"id": id, "ok": true, "resultado": {
                "efecto": "Creé «Revisar conclusiones» para el viernes 3 de octubre a las 10:00, color Hifa. Va a avisar.",
                "recordatorio": {"id": "nuevo-1", "titulo": "Revisar conclusiones"}, "avisa": true}}),
            Some("recordatorio_borrar") => json!({"id": id, "ok": false, "error": {
                "codigo": "NO_ENCONTRADO", "mensaje": "No hay ningún recordatorio con id «Medico».",
                "datos": {"candidatas": [{"titulo": "Médico", "ruta": "id r1"}]}}}),
            Some("recordatorio_completar") => json!({"id": id, "ok": true, "resultado": {
                "efecto": "Marqué como completado «Médico» de mañana, todo el día.", "id": "r1"}}),
            _ => json!({"id": id, "ok": false, "error": {"codigo": "INVALIDO", "mensaje": "?", "datos": null}}),
        })
    })
}

#[test]
fn el_calendario_se_lee_en_el_orden_de_la_app() {
    let mut e = con_vault("cal-leer", Some(true));
    let _app = app_calendario(&e);
    let (t, err) = llamar(&mut e, "mycelium_recordatorios", json!({"desde": "2026-10-01", "hasta": "2026-10-07"}));
    assert!(!err, "{t}");
    assert!(t.starts_with("2 ocurrencias entre el 2026-10-01 y el 2026-10-07"), "{t}");
    assert!(t.contains("\n- vie 2 oct 2026-10-02 · todo el día · «Médico» · Coral · id r1\n    Llevar estudios"), "{t}");
    assert!(t.contains("- lun 5 oct 2026-10-05 · 10:30 · «Reunión» · Hifa · se repite cada semana · ✓ completada · id r2"), "{t}");
    let (t, err) = llamar(&mut e, "mycelium_recordatorios", json!({"desde": "2027-01-01", "hasta": "2027-01-02"}));
    assert!(!err && t == "No hay recordatorios entre el 2027-01-01 y el 2027-01-02.", "{t}");
}

#[test]
fn escribir_el_calendario_dice_el_efecto_y_el_id() {
    let mut e = con_vault("cal-escribir", Some(true));
    let _app = app_calendario(&e);
    let (t, err) = llamar(&mut e, "mycelium_recordatorio_crear", json!({"titulo": "Revisar conclusiones", "fecha": "2026-10-03", "hora": "10:00"}));
    assert!(!err, "{t}");
    assert!(t.starts_with("Creé «Revisar conclusiones» para el viernes 3 de octubre a las 10:00"), "{t}");
    assert!(t.ends_with("\nid: nuevo-1"), "{t}");
    let (t, err) = llamar(&mut e, "mycelium_recordatorio_completar", json!({"id": "r1", "fecha": "2026-10-02"}));
    assert!(!err && t.starts_with("Marqué como completado") && !t.contains("id:"), "{t}");

    // Los errores de la app llegan con lo que sirve para corregir.
    let (t, err) = llamar(&mut e, "mycelium_recordatorio_crear", json!({"titulo": "X", "fecha": "2026-10-03", "color": "Violeta"}));
    assert!(err && t.starts_with("INVALIDO: `color`"), "{t}");
    let (t, err) = llamar(&mut e, "mycelium_recordatorio_borrar", json!({"id": "Medico"}));
    assert!(err && t.starts_with("NO_ENCONTRADO") && t.contains("Médico — id r1"), "{t}");
}

#[test]
fn el_calendario_sin_app_dice_que_no_se_escribe_a_mano() {
    let mut e = con_vault("cal-cerrada", Some(true));
    for (nombre, args) in [
        ("mycelium_recordatorios", json!({"desde": "2026-10-01", "hasta": "2026-10-07"})),
        ("mycelium_recordatorio_crear", json!({"titulo": "X", "fecha": "2026-10-03"})),
        ("mycelium_recordatorio_borrar", json!({"id": "r1"})),
    ] {
        let (t, err) = llamar(&mut e, nombre, args);
        assert!(err && t.starts_with("APP_CERRADA"), "{nombre}: {t}");
        assert!(t.contains("no escribas .mycelium/recordatorios.json") && t.contains("mycelium-calendario"), "{t}");
    }
    let mut e = con_vault("cal-apagado", Some(false));
    let (t, err) = llamar(&mut e, "mycelium_recordatorio_crear", json!({"titulo": "X", "fecha": "2026-10-03"}));
    assert!(err && t.starts_with("MCP_DESACTIVADO") && t.contains("Configuración → Vault"), "{t}");
    // Lo único que valida el servidor: que los argumentos sean un objeto.
    let (t, err) = llamar(&mut e, "mycelium_recordatorio_borrar", json!("r1"));
    assert!(err && t.starts_with("INVALIDO"), "{t}");
}

// ── Elegir el panel y dividir (`FUN-M-59`) ─────────────────────────────────

/// Una app con dos paneles lado a lado que atiende `abrir` con `panel` y
/// `dividir` como la de verdad: el panel que no existe es `PANEL_INEXISTENTE`
/// con la lista; `panel` también puede ser una posición (`FUN-S-44`), y una que
/// coincide con los dos es `AMBIGUO` con los candidatos.
fn app_paneles(e: &Estado) -> crate::canal::falso::Servidor {
    levantar(e.canal.clone(), move |p| {
        let id = p["id"].clone();
        let a = &p["args"];
        let paneles = json!([
            {"panel": 1, "posicion": "izquierda", "activo": true, "pestanas": [
                {"titulo": "Plan", "ruta": "docs/Plan.md", "tipo": "nota", "activa": true, "sin_guardar": false}
            ]},
            {"panel": 2, "posicion": "derecha", "activo": false, "pestanas": [
                {"titulo": "Grafo de conexiones", "ruta": null, "tipo": "grafo", "activa": true, "sin_guardar": false}
            ]}
        ]);
        // La posición, resuelta como la app: lo que no es izquierda ni derecha no existe.
        let numero = match &a["panel"] {
            Value::String(t) if t == "izquierda" => Some(1),
            Value::String(t) if t == "derecha" => Some(2),
            Value::String(_) => Some(99),
            v => v.as_u64(),
        };
        Some(match p["op"].as_str() {
            Some("abrir" | "dividir") if a["panel"] == "lado" => json!({"id": id, "ok": false, "error": {
                "codigo": "AMBIGUO",
                "mensaje": "Hay 2 paneles que responden a «lado»: el 1 (izquierda), el 2 (derecha).",
                "datos": {"paneles": paneles}}}),
            Some("abrir" | "dividir") if numero.is_some_and(|n| n > 2) => json!({"id": id, "ok": false, "error": {
                "codigo": "PANEL_INEXISTENTE",
                "mensaje": format!("No existe el panel {}: hay 2 paneles, del 1 al 2.", a["panel"]),
                "datos": {"paneles": paneles}}}),
            // `DEF-188`: en el panel 2 (no es el del foco) queda a la vista; el foco, en el 1.
            Some("abrir") => json!({"id": id, "ok": true, "resultado": {
                "abierto": {"titulo": "Plan", "ruta": "docs/Plan.md", "tipo": "nota"},
                "panel": numero.unwrap_or(1), "foco": false, "visible": numero == Some(2), "panel_foco": 1,
                "ya_estaba": false, "salto": null, "revelado": false,
                "avisos": ["También estaba abierta en el panel 1: ahora está en los dos, como cuando el usuario la abre en otro panel."],
                "paneles": paneles}}),
            Some("dividir") => json!({"id": id, "ok": true, "resultado": {
                "panel": 2, "dividido": numero.unwrap_or(1), "direccion": a["direccion"],
                "abierto": if a["objetivo"].is_null() { Value::Null } else { json!({"titulo": "Plan", "ruta": "docs/Plan.md", "tipo": "nota"}) },
                "foco": a["foco"], "panel_foco": if a["foco"] == true { 2 } else { 1 },
                "salto": null, "avisos": [], "paneles": paneles}}),
            _ => json!({"id": id, "ok": false, "error": {"codigo": "INVALIDO", "mensaje": "op desconocida", "datos": null}}),
        })
    })
}

#[test]
fn abrir_en_un_panel_pasa_el_numero_y_dice_si_quedo_en_dos() {
    let mut e = con_vault("abrir-panel", Some(true));
    let _app = app_paneles(&e);
    let (t, err) = llamar(&mut e, "mycelium_abrir", json!({"objetivo": "Plan", "panel": 2}));
    assert!(!err, "{t}");
    assert!(t.starts_with("Abrí «Plan — docs/Plan.md» [nota] en el panel 2"), "{t}");
    assert!(t.contains("Aviso: También estaba abierta en el panel 1"), "{t}");
}

/// `DEF-188`: en otro panel que el del foco, la respuesta dice que se ve ahí y
/// dónde quedó el foco, no «en segundo plano».
#[test]
fn abrir_en_otro_panel_dice_que_se_ve_y_donde_quedo_el_foco() {
    let mut e = con_vault("abrir-otro-panel", Some(true));
    let _app = app_paneles(&e);
    let (t, err) = llamar(&mut e, "mycelium_abrir", json!({"objetivo": "Plan", "panel": 2}));
    assert!(!err, "{t}");
    assert!(
        t.starts_with(
            "Abrí «Plan — docs/Plan.md» [nota] en el panel 2 (derecha): se ve en ese panel, y el foco del usuario \
             quedó en el panel 1 (izquierda)."
        ),
        "{t}"
    );
    assert!(!t.contains("segundo plano"), "{t}");
    // En el panel del foco, sin `foco`, sigue en segundo plano.
    let (t, _) = llamar(&mut e, "mycelium_abrir", json!({"objetivo": "Plan", "panel": 1}));
    assert!(t.contains("en el panel 1 (izquierda), en segundo plano"), "{t}");
}

/// `FUN-S-44`: `panel` como posición; los paneles dicen la suya; una posición
/// que coincide con varios es `AMBIGUO` con los candidatos.
#[test]
fn panel_por_posicion_y_paneles_con_su_posicion() {
    let mut e = con_vault("panel-posicion", Some(true));
    let _app = app_paneles(&e);
    let (t, err) = llamar(&mut e, "mycelium_abrir", json!({"objetivo": "Plan", "panel": "derecha"}));
    assert!(!err && t.contains("en el panel 2 (derecha): se ve en ese panel"), "{t}");
    assert!(t.contains("Panel 1 (izquierda, activo):\n  * Plan"), "{t}");
    assert!(t.contains("Panel 2 (derecha):\n  * Grafo de conexiones [grafo]"), "{t}");

    let (t, err) = llamar(&mut e, "mycelium_abrir", json!({"objetivo": "Plan", "panel": "lado"}));
    assert!(err && t.starts_with("AMBIGUO: Hay 2 paneles que responden a «lado»"), "{t}");
    assert!(t.contains("Los paneles que coinciden:\nPanel 1 (izquierda, activo):"), "{t}");

    let (t, err) = llamar(&mut e, "mycelium_dividir", json!({"direccion": "abajo", "panel": "abajo del todo"}));
    assert!(err && t.starts_with("PANEL_INEXISTENTE"), "{t}");
    assert!(t.contains("Los paneles que hay:"), "{t}");
}

/// `FUN-S-44`: con más de un panel, un `abrir` sin `panel` enseña que se puede
/// elegir; con `panel`, no lo repite.
#[test]
fn abrir_sin_panel_con_varios_paneles_ensena_a_elegir() {
    let mut e = con_vault("abrir-pista", Some(true));
    let _app = app_paneles(&e);
    let pista = "Hay 2 paneles; con `panel` (número o posición, como \"derecha\") eliges en cuál.";
    let (t, err) = llamar(&mut e, "mycelium_abrir", json!({"objetivo": "Plan"}));
    assert!(!err && t.contains(pista), "{t}");
    let (t, _) = llamar(&mut e, "mycelium_abrir", json!({"objetivo": "Plan", "panel": 1}));
    assert!(!t.contains(pista), "{t}");
    // Con un solo panel no hay nada que elegir.
    let mut e = con_vault("abrir-pista-uno", Some(true));
    let _app = app_falsa(&e);
    let (t, _) = llamar(&mut e, "mycelium_abrir", json!({"objetivo": "Plan"}));
    assert!(!t.contains("eliges en cuál"), "{t}");
}

#[test]
fn un_panel_que_no_existe_trae_la_lista_de_paneles() {
    let mut e = con_vault("panel-inexistente", Some(true));
    let _app = app_paneles(&e);
    for (nombre, args) in [
        ("mycelium_abrir", json!({"objetivo": "Plan", "panel": 5})),
        ("mycelium_dividir", json!({"direccion": "derecha", "panel": 5})),
    ] {
        let (t, err) = llamar(&mut e, nombre, args);
        assert!(err && t.starts_with("PANEL_INEXISTENTE: No existe el panel 5"), "{nombre}: {t}");
        assert!(t.contains("Los paneles que hay:\nPanel 1 (izquierda, activo):"), "{t}");
        assert!(t.contains("Panel 2 (derecha):\n  * Grafo de conexiones [grafo]"), "{t}");
    }
}

#[test]
fn dividir_dice_el_panel_nuevo_y_el_foco() {
    let mut e = con_vault("dividir", Some(true));
    let _app = app_paneles(&e);
    let (t, err) = llamar(&mut e, "mycelium_dividir", json!({"direccion": "derecha", "objetivo": "Plan"}));
    assert!(!err, "{t}");
    assert!(
        t.starts_with(
            "Dividí el panel 1: el panel nuevo es el 2, a la derecha, con «Plan — docs/Plan.md» [nota]; se ve ahí, y el \
             foco del usuario quedó en el panel 1 (izquierda)."
        ),
        "{t}"
    );
    assert!(t.contains("Panel 2 (derecha):"), "y los paneles: {t}");
    let (t, err) = llamar(&mut e, "mycelium_dividir", json!({"direccion": "abajo", "foco": true}));
    assert!(!err && t.contains(", abajo, vacío, con el foco"), "{t}");
}

#[test]
fn los_argumentos_invalidos_de_panel_y_dividir_no_llegan_a_la_app() {
    let mut e = con_vault("dividir-invalidos", Some(true));
    // Sin app: si llegaran al canal, el error sería APP_CERRADA.
    for (nombre, args) in [
        ("mycelium_abrir", json!({"objetivo": "x", "panel": 0})),
        ("mycelium_abrir", json!({"objetivo": "x", "panel": "   "})),
        ("mycelium_abrir", json!({"objetivo": "x", "panel": true})),
        ("mycelium_abrir", json!({"objetivo": "x", "panel": 1.5})),
        ("mycelium_dividir", json!({})),
        ("mycelium_dividir", json!({"direccion": "izquierda"})),
        ("mycelium_dividir", json!({"direccion": "derecha", "objetivo": "  "})),
        ("mycelium_dividir", json!({"direccion": "derecha", "ir_a": {"linea": 3}})),
        ("mycelium_dividir", json!({"direccion": "derecha", "objetivo": "x", "ir_a": {"linea": 0}})),
        ("mycelium_dividir", json!({"direccion": "derecha", "foco": "si"})),
        ("mycelium_dividir", json!({"direccion": "derecha", "panel": -1})),
    ] {
        let (t, err) = llamar(&mut e, nombre, args.clone());
        assert!(err && t.starts_with("INVALIDO"), "{nombre} {args} → {t}");
    }
    // Bien formados, sin app: llegan al canal.
    let (t, _) = llamar(&mut e, "mycelium_dividir", json!({"direccion": "abajo", "panel": 2, "objetivo": "Plan", "ir_a": {"texto": "x"}}));
    assert!(t.starts_with("APP_CERRADA"), "{t}");
    // Una posición (`FUN-S-44`) también: qué panel es lo decide la app.
    let (t, _) = llamar(&mut e, "mycelium_abrir", json!({"objetivo": "Plan", "panel": "arriba a la izquierda"}));
    assert!(t.starts_with("APP_CERRADA"), "{t}");
}

// ── Las bandejas (`FUN-S-40`) ──────────────────────────────────────────────

/// Una app que atiende `bandeja` como la de verdad: numera, compara la huella
/// y contesta el efecto ya redactado.
fn app_bandeja(e: &Estado) -> crate::canal::falso::Servidor {
    levantar(e.canal.clone(), move |p| {
        let id = p["id"].clone();
        let a = &p["args"];
        Some(match (p["op"].as_str(), a["accion"].as_str()) {
            (Some("bandeja"), Some("leer")) => json!({"id": id, "ok": true, "resultado": {"accion": "leer", "bandejas": [
                {"bandeja": "vault", "ruta": "Bandeja.md", "existe": true, "huella": "abc123", "entradas": [
                    {"numero": 1, "dia": "2026-11-05", "hora": "09:40", "texto": "La panadería", "tarea": null, "debajo": 0},
                    {"numero": 2, "dia": "2026-11-05", "hora": "10:05", "texto": "Renovar el dominio", "tarea": "pendiente", "debajo": 1},
                    {"numero": 3, "dia": "2026-11-06", "hora": null, "texto": "Sin hora", "tarea": "hecha", "debajo": 0}
                ]},
                {"bandeja": "personal", "ruta": "C:\\datos\\Bandeja personal.md", "existe": false, "huella": null, "entradas": []}
            ]}}),
            (Some("bandeja"), Some("quitar")) if a["huella"] != "abc123" => json!({"id": id, "ok": false, "error": {
                "codigo": "CAMBIO_CONCURRENTE",
                "mensaje": "la Bandeja del vault cambió desde que la leíste (una captura, una edición): los números ya no son los mismos. No se quitó nada: vuelve a leerla y elige de nuevo.",
                "datos": null}}),
            (Some("bandeja"), Some("quitar")) => json!({"id": id, "ok": true, "resultado": {
                "accion": "quitar", "bandeja": a["bandeja"], "ruta": "Bandeja.md",
                "efecto": "Quité 1 entrada de la Bandeja del vault: «Sin hora». El día 2026-11-06 quedó vacío y se fue su encabezado.",
                "huella": "def456", "quedan": 2}}),
            _ => json!({"id": id, "ok": false, "error": {"codigo": "INVALIDO", "mensaje": "?", "datos": null}}),
        })
    })
}

#[test]
fn la_bandeja_se_lee_numerada_por_dia_con_su_huella() {
    let mut e = con_vault("bandeja-leer", Some(true));
    let _app = app_bandeja(&e);
    let (t, err) = llamar(&mut e, "mycelium_bandeja", json!({}));
    assert!(!err, "{t}");
    assert!(t.starts_with("Bandeja del vault — Bandeja.md · 3 entradas · huella abc123\n## 2026-11-05\n  1. 09:40 La panadería\n"), "{t}");
    assert!(t.contains("\n  2. 10:05 Renovar el dominio [tarea pendiente] (+1 línea debajo)\n## 2026-11-06\n  3. Sin hora [tarea hecha]"), "{t}");
    assert!(t.contains("Bandeja personal — C:\\datos\\Bandeja personal.md: todavía no existe"), "{t}");
    assert!(t.ends_with("Para quitar: accion «quitar» con la `bandeja`, su `huella` y los números de `entradas`."), "{t}");
}

#[test]
fn quitar_de_la_bandeja_dice_el_efecto_o_el_cambio_concurrente() {
    let mut e = con_vault("bandeja-quitar", Some(true));
    let _app = app_bandeja(&e);
    let (t, err) = llamar(&mut e, "mycelium_bandeja", json!({"accion": "quitar", "bandeja": "vault", "huella": "abc123", "entradas": [3]}));
    assert!(!err, "{t}");
    assert!(t.starts_with("Quité 1 entrada de la Bandeja del vault: «Sin hora»."), "{t}");
    assert!(t.ends_with("Quedan 2 entradas. Los números cambiaron: para quitar más, vuelve a leerla."), "{t}");
    let (t, err) = llamar(&mut e, "mycelium_bandeja", json!({"accion": "quitar", "bandeja": "vault", "huella": "vieja", "entradas": [1]}));
    assert!(err && t.starts_with("CAMBIO_CONCURRENTE: "), "{t}");
}

#[test]
fn los_argumentos_invalidos_de_la_bandeja_no_llegan_a_la_app() {
    let mut e = con_vault("bandeja-invalidos", Some(true));
    // Sin app: si llegaran al canal, el error sería APP_CERRADA.
    for args in [
        json!({"accion": "vaciar"}),
        json!({"bandeja": "otra"}),
        json!({"accion": "quitar", "huella": "abc", "entradas": [1]}),
        json!({"accion": "quitar", "bandeja": "vault", "entradas": [1]}),
        json!({"accion": "quitar", "bandeja": "vault", "huella": "  ", "entradas": [1]}),
        json!({"accion": "quitar", "bandeja": "vault", "huella": "abc"}),
        json!({"accion": "quitar", "bandeja": "vault", "huella": "abc", "entradas": []}),
        json!({"accion": "quitar", "bandeja": "vault", "huella": "abc", "entradas": [0]}),
        json!({"accion": "quitar", "bandeja": "personal", "huella": "abc", "entradas": ["1"]}),
        json!("leer"),
    ] {
        let (t, err) = llamar(&mut e, "mycelium_bandeja", args.clone());
        assert!(err && t.starts_with("INVALIDO"), "{args} → {t}");
    }
    // Bien formado, sin app: dice qué hacer sin ella.
    let (t, err) = llamar(&mut e, "mycelium_bandeja", json!({"bandeja": "personal"}));
    assert!(err && t.starts_with("APP_CERRADA") && t.contains("no la vacíes a mano"), "{t}");
}

// ── Instrucciones de IA desactualizadas (`FUN-S-45`) ───────────────────────

#[test]
fn las_instrucciones_viejas_se_avisan_en_el_estado() {
    use crate::herramientas::redactar_instrucciones;
    let t = redactar_instrucciones(&json!({"instrucciones": {
        "instalada": "2.5.0", "disponible": "2.6.0", "desactualizadas": true, "mas_nuevas": false}}));
    assert_eq!(
        t,
        "\nLas instrucciones de IA de este vault son de la v2.5.0 y Mycelium trae la v2.6.0: pueden faltarte \
         herramientas o parámetros nuevos. Sugiérele al usuario actualizarlas (Configuración → Vault o el aviso \
         en Actividad de la IA)."
    );
    let t = redactar_instrucciones(&json!({"instrucciones": {
        "instalada": "2.7.0", "disponible": "2.6.0", "desactualizadas": false, "mas_nuevas": true}}));
    assert!(t.contains("v2.7.0, más nuevas que las de esta app (v2.6.0)"), "{t}");
    assert!(t.contains("actualizar Mycelium"), "{t}");
    // Al día, sin instrucciones (`null`) o una app que no lo manda: nada.
    for r in [
        json!({"instrucciones": {"instalada": "2.6.0", "disponible": "2.6.0", "desactualizadas": false, "mas_nuevas": false}}),
        json!({"instrucciones": null}),
        json!({}),
    ] {
        assert_eq!(redactar_instrucciones(&r), "", "{r}");
    }
}

#[test]
fn el_estado_trae_el_aviso_de_instrucciones_de_punta_a_punta() {
    let mut e = con_vault("estado-instrucciones", Some(true));
    let _app = levantar(e.canal.clone(), |p| {
        Some(json!({"id": p["id"], "ok": true, "resultado": {
            "etapa": "lista", "paneles": [],
            "instrucciones": {"instalada": "2.5.0", "disponible": "2.6.0", "desactualizadas": true, "mas_nuevas": false}}}))
    });
    let (t, err) = llamar(&mut e, "mycelium_estado", json!({}));
    assert!(!err, "{t}");
    let lineas: Vec<&str> = t.lines().collect();
    assert!(lineas[0].starts_with("app: abierta · control: encendido"), "{t}");
    assert!(
        lineas[1].starts_with("Las instrucciones de IA de este vault son de la v2.5.0"),
        "va debajo de la cabecera: {t}"
    );
}
