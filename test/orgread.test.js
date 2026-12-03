'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { PDFDocument, StandardFonts } = require('pdf-lib');
const { readOrgchart } = require('../src/lib/orgread');

// Organigramme fictif : une gérante, deux responsables, leurs équipes (dont une en pile verticale)
async function chart() {
  const doc = await PDFDocument.create(); const page = doc.addPage([842, 595]); const font = await doc.embedFont(StandardFonts.Helvetica);
  const card = (x, yTop, name, job) => { const y = 595 - yTop; page.drawText(name, { x: x - font.widthOfTextAtSize(name, 10) / 2, y, size: 10, font }); page.drawText(job, { x: x - font.widthOfTextAtSize(job, 8) / 2, y: y - 12, size: 8, font }); };
  card(421, 60, 'MOREL Diane', 'Gérante');
  card(220, 160, 'HOARAU Rémi', 'Responsable pédagogique'); card(620, 160, 'FONTAINE Marie', 'Responsable administrative');
  card(150, 260, 'TECHER Léa', 'Formatrice'); card(290, 260, 'GRONDIN Kévin', 'Formateur');
  // pile verticale sous FONTAINE
  card(620, 260, 'RIVIERE Inès', 'Assistante'); card(620, 320, 'DIJOUX Paul', 'Assistant'); card(620, 380, 'LEBON Noé', 'Assistant');
  return Buffer.from(await doc.save());
}

test("lecture d'un organigramme PDF : niveaux et rattachements proposés", async () => {
  const names = [['Diane', 'Morel'], ['Rémi', 'Hoarau'], ['Marie', 'Fontaine'], ['Léa', 'Técher'], ['Kévin', 'Grondin'], ['Inès', 'Rivière'], ['Paul', 'Dijoux'], ['Noé', 'Lebon'], ['Absent', 'Personne']];
  const emps = names.map(([first_name, last_name], i) => ({ id: i + 1, first_name, last_name }));
  const r = await readOrgchart(await chart(), emps);
  const by = (n) => r.proposals.find((p) => p.name.toLowerCase().endsWith(n.toLowerCase()));
  assert.equal(r.proposals.length, 8); assert.deepEqual(r.not_found, ['Absent PERSONNE']);
  assert.equal(by('Morel').org_level, 'direction'); assert.equal(by('Morel').manager_id, null);
  assert.equal(by('Hoarau').manager, 'Diane MOREL'); assert.equal(by('Fontaine').manager, 'Diane MOREL');
  assert.equal(by('Hoarau').org_level, 'responsable');
  assert.equal(by('Técher').manager, 'Rémi HOARAU'); assert.equal(by('Grondin').manager, 'Rémi HOARAU');
  assert.equal(by('Rivière').manager, 'Marie FONTAINE');
  assert.equal(by('Dijoux').manager, 'Marie FONTAINE', 'pile verticale : dépend de la tête');
  assert.equal(by('Lebon').manager, 'Marie FONTAINE');
  assert.equal(by('Lebon').org_level, 'salarie');
});
