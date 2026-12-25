"""Parts of a model that take turns on the GPU."""


def waits_in_place(module):
    """Changes what cpu() does to a part whose weights never change: it goes back to the weights it was loaded with and
    drops the GPU's copy. PyTorch copies them back into new memory instead. That takes as long as bringing them, and
    after twenty meshes the process had grown from 16 to 33 GB and the computer was swapping."""
    loaded = [(weight, weight.data) for weight in (*module.parameters(), *module.buffers())]

    def cpu():
        for weight, data in loaded:
            weight.data = data
        return module

    module.cpu = cpu
