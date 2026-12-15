// Regenerate the checked-in, self-contained FileFlows imports: node generate.cjs
const fs = require('node:fs');
const path = require('node:path');
const runPreset = require('./run-preset.cjs');

const presets = [
  {
    id: 'hevc',
    name: 'Stackarr H.265 Review Copy',
    description:
      'CPU H.265 from selected 8-bit SDR AVC MKV copies. Already-HEVC and out-of-scope files are skipped. Never replaces the source.',
    input: 'b806cbef-6928-4acf-8b6f-ca79ede1d183',
    function: '18f64d6c-749d-4312-aa87-d024cee833e5'
  },
  {
    id: 'english-original-dubs',
    name: 'Stackarr English Original — Foreign Dub Review Copy',
    description:
      'Only for manually verified English originals. Stream-copies retained tracks and omits explicitly labelled foreign dubs. Never replaces the source.',
    input: '2dbf1bca-d345-4122-9ad9-df93477beefa',
    function: 'd54468aa-2578-469e-bee3-ae0c2e6d3218'
  }
];
for (const preset of presets) {
  const file = path.join(__dirname, `${preset.id}.json`);
  const json = `${JSON.stringify(
    {
      Name: preset.name,
      Type: 0,
      Revision: 1,
      Description: preset.description,
      Icon: 'fas fa-video',
      Properties: { Fields: [], Variables: {} },
      Parts: [
        {
          Uid: preset.input,
          ReadOnly: false,
          FlowElementUid: 'FileFlows.BasicNodes.File.InputFile',
          xPos: 100,
          yPos: 80,
          Inputs: 0,
          Outputs: 1,
          OutputConnections: [{ Input: 1, Output: 1, InputNode: preset.function }],
          Type: 0
        },
        {
          Uid: preset.function,
          Name: 'Create and verify review copy',
          ReadOnly: false,
          FlowElementUid: 'FileFlows.BasicNodes.Functions.Function',
          xPos: 100,
          yPos: 220,
          Inputs: 1,
          Outputs: 1,
          OutputConnections: [],
          Type: 2,
          Model: {
            Outputs: 1,
            Code: `return (${runPreset.toString()})(${JSON.stringify(preset.id)}, Flow, Variables, Logger, System);`
          }
        }
      ]
    },
    null,
    2
  )}\n`;
  if (process.argv.includes('--check')) {
    if (fs.readFileSync(file, 'utf8') !== json) {
      console.error(`${preset.id}.json is stale. Run node stackarr/presets/fileflows/generate.cjs`);
      process.exitCode = 1;
    }
  } else {
    fs.writeFileSync(file, json);
  }
}
