// Правки и комментарии Word: перенос из вебки Нано (hermes-office-review.js), которая раздаёт номера так же,
// как рантайм (number_revisions в office_docx_track.py). Порядок частей и узлов, набор тегов и правило номера
// менять только вместе, иначе человек решит не ту правку.

const CONTENT_KINDS = { ins: "insert", moveTo: "insert", del: "delete", moveFrom: "delete" };
const CELL_CHANGES = new Set(["cellIns", "cellDel", "cellMerge"]);
const REVISIONS = new Set([
    ...Object.keys(CONTENT_KINDS), ...CELL_CHANGES,
    "rPrChange", "pPrChange", "sectPrChange", "tblPrChange", "tblPrExChange", "trPrChange", "tcPrChange", "tblGridChange"
]);
const MOVE_RANGES = new Set(["moveFromRangeStart", "moveFromRangeEnd", "moveToRangeStart", "moveToRangeEnd"]);
const CANONICAL_ID = /^(?:0|[1-9][0-9]{0,8})$/;
const ID_LIMIT = 10 ** 9;
const MARKUP_COMPATIBILITY = "http://schemas.openxmlformats.org/markup-compatibility/2006";
const INLINE_WRAPPERS = new Set(["hyperlink", "smartTag", "sdt", "sdtContent", "customXml", "fldSimple"]);
const SILENT_RUN_PARTS = new Set(["rPr", "lastRenderedPageBreak", "commentReference", "annotationRef"]);

// Атрибут из пространства имён самого элемента: у расширений бывают свои id и name.
function attributeOf(element, name) {
    return element.getAttributeNS(element.namespaceURI, name);
}

// Атрибут расширения Word: w16du:dateUtc, w14:paraId.
function extensionOf(element, name) {
    return Array.from(element.attributes).find(attribute => attribute.localName === name && attribute.namespaceURI !== element.namespaceURI)?.value ?? null;
}

function childOf(parent, name) {
    for (const child of parent?.children ?? []) {
        if (child.localName === name) {
            return child;
        }
    }

    return null;
}

// Видимый текст узла. Внутри вставки вложенное удаление — чужая правка, в её текст не входит.
function textOf(node, withDeleted) {
    let text = "";
    for (const child of node.children) {
        switch (child.localName) {
            case "t":
            case "delText":
                text += child.textContent ?? "";
                break;
            case "tab":
            case "ptab":
                text += node.localName === "r" ? "\t" : "";
                break;
            case "br":
            case "cr":
                text += "\n";
                break;
            case "noBreakHyphen":
                text += "-";
                break;
            case "del":
            case "moveFrom":
                text += withDeleted ? textOf(child, true) : "";
                break;
            case "p":
                text += (text === "" ? "" : "\n") + textOf(child, withDeleted);
                break;
            case "rPr":
            case "pPr":
            case "drawing":
            case "pict":
            case "AlternateContent":
                break;
            default:
                text += textOf(child, withDeleted);
        }
    }

    return text;
}

function hasPicture(node) {
    return Array.from(node.getElementsByTagName("*")).some(child => child.localName === "drawing" || child.localName === "pict");
}

function runHasContent(run) {
    return Array.from(run.children).some(child => !SILENT_RUN_PARTS.has(child.localName));
}

// Своя w:id каждой правке: у одних редакторов она общая на весь файл, у других пропущена, а решают по ней.
// Рантайм раздаёт номера так же (number_revisions в office_docx_track.py): порядок частей и узлов, набор тегов и
// правило номера менять только вместе, иначе человек решит не ту правку.
function numberRevisions(roots) {
    const within = (root, names) => Array.from(root.getElementsByTagNameNS(roots[0].namespaceURI, "*")).filter(node => names(node.localName));
    const marks = roots.flatMap(root => within(root, name => REVISIONS.has(name) || MOVE_RANGES.has(name)));
    const idOf = node => node.getAttributeNS(node.namespaceURI, "id") ?? "";
    const setId = (node, id) => node.setAttributeNS(node.namespaceURI, (node.prefix ? node.prefix + ":" : "") + "id", id);
    const used = new Set(marks.map(idOf).filter(id => CANONICAL_ID.test(id)).map(Number));
    let last = Array.from(used).reduce((most, id) => Math.max(most, id), 0);
    if (last + marks.length >= ID_LIMIT) {
        last = 0;   // выданный номер сам обязан остаться каноническим: иначе при следующем чтении он сменится
    }

    const contentOf = node => JSON.stringify([node.localName, node.getAttributeNS(node.namespaceURI, "author"),
        within(node, name => name === "t" || name === "delText").map(text => text.textContent).join("")]);

    // Надпись Word хранит дважды, в mc:Choice и mc:Fallback: правка во втором виде — та же, что в первом.
    const twins = new Map();
    for (const block of roots.flatMap(root => Array.from(root.getElementsByTagNameNS(MARKUP_COMPATIBILITY, "AlternateContent")))) {
        const [first, second] = ["Choice", "Fallback"].map(name => {
            const view = Array.from(block.children).find(child => child.localName === name && child.namespaceURI === MARKUP_COMPATIBILITY);
            return view ? within(view, candidate => REVISIONS.has(candidate)) : null;
        });
        if (first && second && first.length === second.length && first.every((node, index) => contentOf(node) === contentOf(second[index]))) {
            second.forEach((node, index) => { if (!twins.has(node)) { twins.set(node, first[index]); } });
        }
    }

    const taken = new Set();
    for (const node of marks) {
        if (MOVE_RANGES.has(node.localName) || twins.has(node)) {
            continue;
        }

        let id = idOf(node);
        if (taken.has(id) || !CANONICAL_ID.test(id)) {
            do {
                last++;
            } while (used.has(last));

            id = String(last);
            setId(node, id);
        }

        taken.add(id);
    }

    for (let [node, original] of twins) {
        while (twins.has(original)) {
            original = twins.get(original);
        }

        setId(node, idOf(original));
    }
}

// Группы правок одной части документа. Соседние правки одного автора — одно решение: замена приходит парой
// w:del + w:ins, вставленный абзац — вставкой текста и вставкой знака абзаца, строка таблицы — правкой строки и ячеек.
function collectGroups(root) {
    const groups = [];
    const moves = { from: null, to: null };

    const create = (node, kind, role, unit) => {
        const group = {
            author: attributeOf(node, "author") ?? "",
            date: extensionOf(node, "dateUtc") ?? attributeOf(node, "date") ?? "",
            unit,
            move: null,
            parent: null,         // правка, внутри которой лежит эта, и вид её узла: "insert" или "delete"
            within: null,
            ids: [],
            places: [],
            pieces: [],
            picture: false
        };
        groups.push(group);
        return join(group, node, kind, role);
    };

    const join = (group, node, kind, role, target = node) => {
        group.ids.push(attributeOf(node, "id"));
        group.places.push({ node: target, kind, role });
        return group;
    };

    const nest = (group, inside) => {
        group.parent = inside?.group ?? null;
        group.within = inside?.kind ?? null;
        return group;
    };

    // Оформление собирается одной правкой на абзац или таблицу: по отдельным run его никто не решает.
    const format = (bucket, node, role, target, unit, text, inside = null) => {
        const key = [unit, groups.indexOf(inside?.group), attributeOf(node, "author") ?? ""].join("|");
        let group = bucket.get(key);
        if (!group) {
            group = nest(create(node, "format", role, unit), inside);
            group.places[0].node = target;
            bucket.set(key, group);
        } else {
            join(group, node, "format", role, target);
        }

        if (text) {
            group.pieces.push({ kind: "format", text });
        }
    };

    const scanInline = (parent, context, inside) => {
        for (const child of parent.children) {
            const name = child.localName;
            const kind = CONTENT_KINDS[name];
            if (kind) {
                const move = name === "moveFrom" ? moves.from : name === "moveTo" ? moves.to : null;
                const last = inside ? null : context.last;
                let group;
                if (last && last.author === (attributeOf(child, "author") ?? "") && last.move === move) {
                    group = join(last, child, kind, "inline");
                } else {
                    group = nest(create(child, kind, "inline", "text"), inside);
                    group.move = move;
                    context.count++;
                }

                group.pieces.push({ kind, text: textOf(child, kind === "delete") });
                group.picture ||= hasPicture(child);
                if (!inside) {
                    context.last = group;
                }

                scanInline(child, context, { group, kind });
            } else if (name === "r") {
                const change = childOf(childOf(child, "rPr"), "rPrChange");
                if (change) {
                    format(context.formats, change, "run", child, "format", textOf(child, true), inside);
                }

                if (!inside && runHasContent(child)) {
                    context.last = null;
                    context.plain = true;
                }

                scanBlocks(child);
            } else if (INLINE_WRAPPERS.has(name)) {
                scanInline(child, context, inside);
            } else if (name === "oMath" || name === "oMathPara") {
                context.last = null;
                context.plain = true;
            } else {
                trackMove(child);
            }
        }
    };

    const trackMove = node => {
        switch (node.localName) {
            case "moveFromRangeStart":
                moves.from = attributeOf(node, "name") ?? attributeOf(node, "id");
                break;
            case "moveToRangeStart":
                moves.to = attributeOf(node, "name") ?? attributeOf(node, "id");
                break;
            case "moveFromRangeEnd":
                moves.from = null;
                break;
            case "moveToRangeEnd":
                moves.to = null;
                break;
        }
    };

    const scanSection = section => {
        const change = childOf(section, "sectPrChange");
        if (change) {
            create(change, "format", "section", "page").places[0].node = section;
        }
    };

    const scanParagraph = paragraph => {
        const context = { last: null, plain: false, count: 0, formats: new Map() };
        const properties = childOf(paragraph, "pPr");
        const markProperties = childOf(properties, "rPr");
        // Знак абзаца решается вместе с текстом, который к нему примыкает, поэтому разбирается после текста,
        // а имя перемещения запоминается сейчас: диапазон может закрыться внутри абзаца.
        const marks = Array.from(markProperties?.children ?? []).filter(child => CONTENT_KINDS[child.localName]);
        const around = { ...moves };
        const start = groups.length;
        scanInline(paragraph, context, null);

        for (const mark of marks) {
            const kind = CONTENT_KINDS[mark.localName];
            const move = mark.localName === "moveFrom" ? around.from ?? moves.from : mark.localName === "moveTo" ? around.to ?? moves.to : null;
            const last = context.last;
            if (last && last.author === (attributeOf(mark, "author") ?? "") && last.places[last.places.length - 1].kind === kind) {
                join(last, mark, kind, "mark", paragraph);
                if (!context.plain && context.count === 1 && last.places.every(place => place.kind === kind)) {
                    last.unit = "paragraph";
                }
            } else {
                const group = create(mark, kind, "mark", "mark");
                group.places[0].node = paragraph;
                group.move = move;
                group.pieces.push({ kind, text: "" });
            }
        }

        for (const change of [childOf(properties, "pPrChange"), childOf(markProperties, "rPrChange")]) {
            if (change) {
                format(context.formats, change, "paragraph", paragraph, "format", null);
            }
        }

        const whole = context.last?.unit === "paragraph" ? context.last : null;
        for (const group of groups.slice(start)) {
            if (group.unit === "format" && group.pieces.length === 0) {
                group.pieces.push({ kind: "format", text: textOf(paragraph, false) });
            }

            if (group.unit === "format" && !group.parent && whole) {
                nest(group, { group: whole, kind: whole.places[0].kind });
            }
        }

        const section = childOf(properties, "sectPr");
        if (section) {
            scanSection(section);
        }
    };

    const scanTable = table => {
        const formats = new Map();
        const start = groups.length;
        const note = (node, target, role, unit) => format(formats, node, role, target, unit, null);
        for (const change of [childOf(childOf(table, "tblPr"), "tblPrChange"), childOf(childOf(table, "tblGrid"), "tblGridChange")]) {
            if (change) {
                note(change, table, "table", "table-format");
            }
        }

        const rows = [];
        const scanRows = parent => {
            for (const child of parent.children) {
                if (child.localName === "tr") {
                    rows.push(scanRow(child, note));
                } else if (child.localName === "sdt" || child.localName === "sdtContent" || child.localName === "customXml") {
                    scanRows(child);
                } else {
                    trackMove(child);
                }
            }
        };
        scanRows(table);

        // Таблица добавлена или удалена целиком: решение одно, а не по строке.
        const first = rows[0];
        if (rows.length > 1 && first && rows.every(row => row && row.author === first.author && row.places[0].kind === first.places[0].kind)
            && groups.length - start === rows.length) {
            for (const row of rows.slice(1)) {
                first.ids.push(...row.ids);
                first.places.push(...row.places);
                first.pieces.push(...row.pieces);
                groups.splice(groups.indexOf(row), 1);
            }

            first.unit = "table";
        }
    };

    // Возвращает группу строки, если правка строки покрывает всё её содержимое, иначе null.
    const scanRow = (row, note) => {
        const properties = childOf(row, "trPr");
        for (const change of [childOf(properties, "trPrChange"), childOf(childOf(row, "tblPrEx"), "tblPrExChange")]) {
            if (change) {
                note(change, row, "row", "table-format");
            }
        }

        const mark = Array.from(properties?.children ?? []).find(child => CONTENT_KINDS[child.localName]);
        const kind = mark ? CONTENT_KINDS[mark.localName] : null;
        const start = groups.length;
        const group = mark ? create(mark, kind, "row", "row") : null;
        if (group) {
            group.places[0].node = row;
        }

        const scanCells = parent => {
            for (const child of parent.children) {
                if (child.localName === "tc") {
                    const cellProperties = childOf(child, "tcPr");
                    for (const item of cellProperties?.children ?? []) {
                        if (item.localName === "tcPrChange") {
                            note(item, child, "cell", "table-format");
                        } else if (CELL_CHANGES.has(item.localName)) {
                            note(item, child, "cell", "cells");
                        }
                    }

                    scanBlocks(child);
                } else if (INLINE_WRAPPERS.has(child.localName)) {
                    scanCells(child);
                }
            }
        };
        scanCells(row);
        if (!group) {
            return null;
        }

        let covered = true;
        const contents = groups.splice(start + 1);
        for (const inner of contents) {
            if (inner.author === group.author && inner.places.every(place => place.kind === kind)) {
                group.ids.push(...inner.ids);
                group.places.push(...inner.places);
                for (const other of contents.filter(other => other.parent === inner)) {
                    other.parent = group;
                }
            } else {
                if (!inner.parent) {
                    nest(inner, { group, kind });
                }

                groups.push(inner);
                covered = false;
            }
        }

        const cells = Array.from(row.children).filter(child => child.localName === "tc");
        group.pieces.push({ kind, text: cells.map(cell => textOf(cell, kind === "delete").trim()).filter(Boolean).join(" · ") });
        return covered ? group : null;
    };

    const scanBlocks = parent => {
        for (const child of parent.children) {
            switch (child.localName) {
                case "p":
                    scanParagraph(child);
                    break;
                case "tbl":
                    scanTable(child);
                    break;
                case "sectPr":
                    scanSection(child);
                    break;
                case "rPr":
                case "pPr":
                case "t":
                    break;
                default:
                    trackMove(child);
                    scanBlocks(child);
            }
        }
    };

    scanBlocks(root);
    return groups;
}

// Одно решение — одна карточка: обе стороны перемещения и оба вида надписи с одним номером правки.
function mergeGroups(groups) {
    const merged = [];
    const byKey = new Map();
    for (const group of groups) {
        const keys = [...group.ids.map(id => "id:" + id), ...(group.move === null ? [] : ["move:" + group.move])];
        const known = Array.from(new Set(keys.map(key => byKey.get(key)).filter(Boolean)));
        let owner = known.shift();
        if (!owner) {
            owner = group;
            merged.push(group);
        } else {
            for (const other of [...known, group]) {
                // Одна и та же правка дважды (mc:AlternateContent хранит надпись в двух видах): текст не повторяется.
                const repeated = other.ids.every(id => owner.ids.includes(id));
                owner.unit = other.move !== null && other.move === owner.move ? "move" : repeated ? owner.unit : "mixed";
                owner.ids.push(...other.ids);
                owner.places.push(...other.places);
                if (!repeated) {
                    owner.pieces.push(...other.pieces);
                }

                const index = merged.indexOf(other);
                if (index >= 0) {
                    merged.splice(index, 1);
                }

                for (const item of groups) {
                    if (item.parent === other) {
                        item.parent = owner;
                    }
                }

                for (const [key, value] of byKey) {
                    if (value === other) {
                        byKey.set(key, owner);
                    }
                }
            }
        }

        for (const key of keys) {
            byKey.set(key, owner);
        }
    }

    return merged;
}

function readComments(commentsXml, extendedXml) {
    const comments = new Map();
    if (!commentsXml) {
        return comments;
    }

    const byParagraph = new Map();
    for (const node of commentsXml.documentElement.children) {
        if (node.localName !== "comment") {
            continue;
        }

        const id = attributeOf(node, "id");
        const paragraphs = Array.from(node.children).filter(child => child.localName === "p");
        const comment = {
            type: "comment",
            key: "c" + id,
            id,
            author: attributeOf(node, "author") ?? "",
            date: extensionOf(node, "dateUtc") ?? attributeOf(node, "date") ?? "",
            text: paragraphs.map(paragraph => textOf(paragraph, false)).join("\n").trim(),
            replies: [],
            hidden: false,
            anchors: [],
            marks: []
        };
        comments.set(id, comment);
        const paragraphId = paragraphs.length > 0 ? extensionOf(paragraphs[paragraphs.length - 1], "paraId") : null;
        if (paragraphId) {
            byParagraph.set(paragraphId, comment);
        }
    }

    const replies = [];
    for (const node of extendedXml?.documentElement.children ?? []) {
        const comment = byParagraph.get(attributeOf(node, "paraId"));
        if (!comment) {
            continue;
        }

        const parent = byParagraph.get(attributeOf(node, "paraIdParent"));
        if (parent && parent !== comment) {
            replies.push([comment, parent]);
        } else if (/^(1|true|on)$/.test(attributeOf(node, "done") ?? "")) {
            comment.hidden = true;
        }
    }

    for (const [comment, parent] of replies) {
        comment.hidden = true;
        parent.replies.push(comment);
    }

    return comments;
}

export { REVISIONS, CELL_CHANGES, CONTENT_KINDS, MOVE_RANGES, attributeOf, childOf, textOf, numberRevisions, collectGroups, mergeGroups, readComments };
