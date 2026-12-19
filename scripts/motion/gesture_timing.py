"""Private two-beat test only. Keep the workspace single-sentence request unchanged."""
import sys


def split_beats(recipe):
    if recipe['prompt'].count(', then ') != 1:
        raise ValueError('Expected two actions joined with ", then "')
    return recipe | {'prompt': recipe['prompt'].replace(', then ', '. then '),
                     'segments': [recipe['duration'] / 2] * 2}


if __name__ == '__main__':
    from generate import launch, request
    sys.exit(launch(split_beats(request(sys.argv[1:]))))
