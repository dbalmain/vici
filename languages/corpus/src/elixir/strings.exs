plain = "tab\there, newline\n, quote\" and backslash\\"
interp = "answer: #{answer} and #{1 + 2}"
hash_alone = "a # in a string"
charlist = 'charlist #{interp}'
heredoc = """
  first line
  "quoted" and \""" escaped
  #{interp}
  """
single_heredoc = '''
  single heredoc
  '''
continued = """
line one \
line two
"""
empty = ""
