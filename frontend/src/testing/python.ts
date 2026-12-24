export function unittestCode(path: string) {
  return `import importlib.util
import pathlib
import unittest

test_file = pathlib.Path("/project") / ${JSON.stringify(path)}
parent = test_file.parent
package = []
while (parent / "__init__.py").is_file() and parent.name.isidentifier() and parent != pathlib.Path("/project"):
    package.insert(0, parent.name)
    parent = parent.parent
sys.path.insert(0, str(parent))
if not package:
    sys.path.insert(0, str(test_file.parent))
module_name = ".".join([*package, test_file.stem if test_file.stem.isidentifier() else "_rev9_test"])
spec = importlib.util.spec_from_file_location(module_name, test_file)
module = importlib.util.module_from_spec(spec)
sys.modules[module_name] = module
try:
    spec.loader.exec_module(module)
    suite = unittest.defaultTestLoader.loadTestsFromModule(module)
except SystemExit as error:
    raise RuntimeError("Test module exited during discovery. Guard unittest.main() with if __name__ == '__main__'.") from error
if suite.countTestCases() == 0:
    raise RuntimeError("No unittest tests were collected.")
result = unittest.TextTestRunner(verbosity=2, stream=sys.stdout).run(suite)
if not result.wasSuccessful():
    raise RuntimeError("unittest reported failures or errors.")
if result.testsRun == len(result.skipped):
    raise RuntimeError("All collected tests were skipped.")
`
}
