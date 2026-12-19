// Exempel på en sajts Worker. En riktig sajt importerar från '@digitalhantverk/formular'.
import { createFormWorker } from '../../src/index';
import { exampleConfig } from '../config';

export default createFormWorker(exampleConfig);
