// The hidden first line that says which story an issue is: number, path and commit.
export const MARK=/^<!-- branch-valet:story v1 story=(\d+\.\d+[a-z]?) path=(\S+) commit=([0-9a-f]{7,64}) -->\r?\n/;
