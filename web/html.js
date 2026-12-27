// Templates in plain JavaScript, so that nothing has to be compiled. Values become text or
// attributes, never markup.
import htm from 'htm';
import {h} from 'preact';

export const html=htm.bind(h);
